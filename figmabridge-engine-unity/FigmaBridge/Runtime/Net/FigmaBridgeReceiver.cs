using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using FigmaBridge.IR;
using FigmaBridge.Assets;
using UnityEngine;
using UnityEngine.Events;

namespace FigmaBridge.Net
{
    /// <summary>
    /// Connection state of the <see cref="FigmaBridgeReceiver"/>.
    /// </summary>
    public enum FigmaBridgeConnectionState
    {
        Disconnected,
        Connecting,
        Connected,
        Reconnecting
    }

    [Serializable]
    public class ConnectionStateUnityEvent : UnityEngine.Events.UnityEvent<FigmaBridgeConnectionState>
    {
    }

    [Serializable]
    public class DocumentReceivedUnityEvent : UnityEngine.Events.UnityEvent<IRDocument>
    {
    }

    [Serializable]
    public class PatchAppliedUnityEvent : UnityEngine.Events.UnityEvent<IRDocument>
    {
    }

    /// <summary>
    /// MonoBehaviour that connects to a local FigmaBridge daemon over a raw
    /// WebSocket (System.Net.WebSockets.ClientWebSocket, no external
    /// dependencies), receives IR documents / patches / assets, and exposes
    /// them via events for the UI Toolkit renderer to consume. All socket IO
    /// happens on a dedicated background thread; every Unity API call is
    /// marshaled back to the main thread through a ConcurrentQueue pumped
    /// from <see cref="Update"/>.
    /// </summary>
    public class FigmaBridgeReceiver : MonoBehaviour, IDisposable
    {
        [Header("Connection")]
        public string host = "127.0.0.1";
        public int port = 4300;
        public bool autoConnect = true;
        public bool reconnectEnabled = true;

        [Header("Backoff")]
        public float minBackoffSeconds = 0.5f;
        public float maxBackoffSeconds = 10f;

        [Header("Events")]
        public DocumentReceivedUnityEvent unityOnDocumentReceived = new DocumentReceivedUnityEvent();
        public PatchAppliedUnityEvent unityOnPatchApplied = new PatchAppliedUnityEvent();
        public ConnectionStateUnityEvent unityOnConnectionStateChanged = new ConnectionStateUnityEvent();

        /// <summary>Raised on the main thread whenever a full IR document is received.</summary>
        public event Action<IRDocument> OnDocumentReceived;

        /// <summary>Raised on the main thread after patches are applied, with the resulting document.</summary>
        public event Action<IRDocument> OnPatchApplied;

        /// <summary>Raised on the main thread whenever the connection state changes.</summary>
        public event Action<FigmaBridgeConnectionState> OnConnectionStateChanged;

        public FigmaBridgeConnectionState State { get; private set; } = FigmaBridgeConnectionState.Disconnected;

        public DateTime LastSyncUtc { get; private set; } = DateTime.MinValue;

        public IRDocument CurrentDocument { get; private set; }

        private ClientWebSocket _socket;
        private CancellationTokenSource _lifecycleCts;
        private Thread _receiveThread;
        private readonly ConcurrentQueue<Action> _mainThreadQueue = new ConcurrentQueue<Action>();
        private readonly System.Random _jitterRandom = new System.Random();
        private volatile bool _shouldRun;
        private volatile bool _disposed;
        private Dictionary<string, object> _rawDocSnapshot;
        private int _reconnectAttempt;

        private const string AssetsSubfolder = "FigmaBridge/Assets";

        // ------------------------------------------------------------
        // Unity lifecycle
        // ------------------------------------------------------------

        private void Awake()
        {
            if (unityOnDocumentReceived == null) unityOnDocumentReceived = new DocumentReceivedUnityEvent();
            if (unityOnPatchApplied == null) unityOnPatchApplied = new PatchAppliedUnityEvent();
            if (unityOnConnectionStateChanged == null) unityOnConnectionStateChanged = new ConnectionStateUnityEvent();
        }

        private void Start()
        {
            if (autoConnect)
            {
                Connect();
            }
        }

        private void Update()
        {
            // Drain the main-thread queue. Bound the work per frame so a
            // burst of messages cannot stall rendering indefinitely.
            int processed = 0;
            while (processed < 256 && _mainThreadQueue.TryDequeue(out Action action))
            {
                try
                {
                    action?.Invoke();
                }
                catch (Exception ex)
                {
                    Debug.LogError("[FigmaBridge] Exception while processing main-thread action: " + ex);
                }
                processed++;
            }
        }

        private void OnDestroy()
        {
            Dispose();
        }

        private void OnApplicationQuit()
        {
            Dispose();
        }

        /// <summary>
        /// Ensures sockets/threads do not survive a domain reload in the
        /// editor (which would otherwise leak native socket handles and
        /// background threads across play-mode sessions).
        /// </summary>
        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        private static void RegisterDomainReloadCleanup()
        {
#if UNITY_EDITOR
            UnityEditor.AssemblyReloadEvents.beforeAssemblyReload += () =>
            {
                var receivers = UnityEngine.Object.FindObjectsOfType<FigmaBridgeReceiver>();
                foreach (var r in receivers)
                {
                    r.Dispose();
                }
            };
#endif
        }

        // ------------------------------------------------------------
        // Public API
        // ------------------------------------------------------------

        public void Connect()
        {
            if (_shouldRun)
            {
                return;
            }

            _shouldRun = true;
            _disposed = false;
            _reconnectAttempt = 0;
            _lifecycleCts = new CancellationTokenSource();

            _receiveThread = new Thread(() => ConnectionLoop(_lifecycleCts.Token))
            {
                IsBackground = true,
                Name = "FigmaBridgeReceiver-Socket"
            };
            _receiveThread.Start();
        }

        public void Disconnect()
        {
            _shouldRun = false;

            try
            {
                _lifecycleCts?.Cancel();
            }
            catch (ObjectDisposedException)
            {
                // Already disposed; safe to ignore.
            }

            EnqueueMainThread(() => SetState(FigmaBridgeConnectionState.Disconnected));
        }

        /// <summary>
        /// Requests a fresh FULL_SYNC by re-sending HELLO. The daemon is
        /// expected to respond with a FULL_SYNC message. This does not
        /// itself guarantee a resync (that is up to the daemon protocol),
        /// but is the client-side trigger used by the editor "Force Full
        /// Sync" button.
        /// </summary>
        public void RequestFullSync()
        {
            SendHello();
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            _shouldRun = false;

            try
            {
                _lifecycleCts?.Cancel();
            }
            catch (Exception)
            {
                // ignore
            }

            try
            {
                if (_socket != null)
                {
                    if (_socket.State == WebSocketState.Open || _socket.State == WebSocketState.CloseReceived)
                    {
                        try
                        {
                            _socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "disposing", CancellationToken.None).Wait(500);
                        }
                        catch (Exception)
                        {
                            // best effort close
                        }
                    }
                    _socket.Dispose();
                    _socket = null;
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Exception while disposing socket: " + ex.Message);
            }

            try
            {
                _lifecycleCts?.Dispose();
            }
            catch (Exception)
            {
                // ignore
            }

            _lifecycleCts = null;

            if (_receiveThread != null && _receiveThread.IsAlive && Thread.CurrentThread != _receiveThread)
            {
                _receiveThread.Join(500);
            }
            _receiveThread = null;
        }

        // ------------------------------------------------------------
        // Background thread: connection + receive loop with reconnect
        // ------------------------------------------------------------

        private void ConnectionLoop(CancellationToken lifecycleToken)
        {
            while (_shouldRun && !lifecycleToken.IsCancellationRequested)
            {
                try
                {
                    EnqueueMainThread(() => SetState(_reconnectAttempt == 0
                        ? FigmaBridgeConnectionState.Connecting
                        : FigmaBridgeConnectionState.Reconnecting));

                    RunSingleConnectionAsync(lifecycleToken).GetAwaiter().GetResult();
                }
                catch (OperationCanceledException)
                {
                    // Normal shutdown path.
                    break;
                }
                catch (Exception ex)
                {
                    Debug.LogWarning("[FigmaBridge] Connection loop error: " + ex.Message);
                }

                if (!_shouldRun || lifecycleToken.IsCancellationRequested)
                {
                    break;
                }

                if (!reconnectEnabled)
                {
                    EnqueueMainThread(() => SetState(FigmaBridgeConnectionState.Disconnected));
                    break;
                }

                _reconnectAttempt++;
                float backoff = ComputeBackoffSeconds(_reconnectAttempt);
                try
                {
                    Task.Delay(TimeSpan.FromSeconds(backoff), lifecycleToken).GetAwaiter().GetResult();
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }

            EnqueueMainThread(() => SetState(FigmaBridgeConnectionState.Disconnected));
        }

        private float ComputeBackoffSeconds(int attempt)
        {
            double baseDelay = minBackoffSeconds * Math.Pow(2, Math.Max(0, attempt - 1));
            baseDelay = Math.Min(baseDelay, maxBackoffSeconds);
            double jitterFactor = 1.0 + ((_jitterRandom.NextDouble() * 2.0 - 1.0) * 0.2); // +/-20%
            double result = baseDelay * jitterFactor;
            return (float)Math.Max(0.05, Math.Min(result, maxBackoffSeconds));
        }

        private async Task RunSingleConnectionAsync(CancellationToken lifecycleToken)
        {
            using (var socket = new ClientWebSocket())
            {
                _socket = socket;
                Uri uri = new Uri(string.Format(CultureInfo.InvariantCulture, "ws://{0}:{1}/", host, port));

                using (var connectCts = CancellationTokenSource.CreateLinkedTokenSource(lifecycleToken))
                {
                    connectCts.CancelAfter(TimeSpan.FromSeconds(10));
                    await socket.ConnectAsync(uri, connectCts.Token).ConfigureAwait(false);
                }

                _reconnectAttempt = 0;
                EnqueueMainThread(() => SetState(FigmaBridgeConnectionState.Connected));

                SendHello();

                var buffer = new byte[8192];
                while (_shouldRun && socket.State == WebSocketState.Open && !lifecycleToken.IsCancellationRequested)
                {
                    string message = await ReceiveFullMessageAsync(socket, buffer, lifecycleToken).ConfigureAwait(false);
                    if (message == null)
                    {
                        // Remote closed the socket gracefully.
                        break;
                    }

                    try
                    {
                        HandleRawMessage(message);
                    }
                    catch (Exception ex)
                    {
                        Debug.LogError("[FigmaBridge] Failed to handle incoming message: " + ex.Message);
                    }
                }
            }

            _socket = null;
        }

        private async Task<string> ReceiveFullMessageAsync(ClientWebSocket socket, byte[] buffer, CancellationToken token)
        {
            using (var ms = new MemoryStream())
            {
                WebSocketReceiveResult result;
                do
                {
                    result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), token).ConfigureAwait(false);

                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        return null;
                    }

                    ms.Write(buffer, 0, result.Count);
                }
                while (!result.EndOfMessage);

                return Encoding.UTF8.GetString(ms.ToArray());
            }
        }

        private void SendHello()
        {
            var envelope = new Dictionary<string, object>
            {
                { "id", Guid.NewGuid().ToString("N") },
                { "timestamp", (double)DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() },
                { "type", BridgeMessageType.Hello },
                { "clientType", "ENGINE" },
                { "clientName", "Unity" },
                { "protocolVersion", "1.0.0" }
            };
            SendJson(envelope);
        }

        private void SendPong(string replyToId)
        {
            var envelope = new Dictionary<string, object>
            {
                { "id", Guid.NewGuid().ToString("N") },
                { "timestamp", (double)DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() },
                { "type", BridgeMessageType.Pong }
            };
            SendJson(envelope);
        }

        private void SendAck(string messageId)
        {
            var envelope = new Dictionary<string, object>
            {
                { "id", Guid.NewGuid().ToString("N") },
                { "timestamp", (double)DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() },
                { "type", BridgeMessageType.Ack },
                { "messageId", messageId },
                { "ok", true }
            };
            SendJson(envelope);
        }

        private void SendJson(Dictionary<string, object> payload)
        {
            try
            {
                string json = MiniJson.Serialize(payload);
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                ClientWebSocket socket = _socket;
                if (socket != null && socket.State == WebSocketState.Open)
                {
                    socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, CancellationToken.None)
                        .GetAwaiter().GetResult();
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Failed to send message: " + ex.Message);
            }
        }

        // ------------------------------------------------------------
        // Message handling (still on background thread; only Unity API
        // touches are deferred via EnqueueMainThread)
        // ------------------------------------------------------------

        private void HandleRawMessage(string json)
        {
            BridgeMessage message;
            try
            {
                message = IRDocumentParser.ParseMessage(json);
            }
            catch (IRParseException ex)
            {
                Debug.LogError("[FigmaBridge] Malformed bridge message: " + ex.Message);
                return;
            }

            switch (message.type)
            {
                case BridgeMessageType.Ping:
                    SendPong(message.id);
                    break;

                case BridgeMessageType.Pong:
                    // No-op; keep-alive acknowledged.
                    break;

                case BridgeMessageType.Hello:
                    // Daemon might echo HELLO back; nothing to do.
                    SendAck(message.id);
                    break;

                case BridgeMessageType.Ack:
                    // Daemon acknowledging one of our messages; nothing to do.
                    break;

                case BridgeMessageType.FullSync:
                    HandleFullSync(message, json);
                    SendAck(message.id);
                    break;

                case BridgeMessageType.Patch:
                    HandlePatch(message);
                    SendAck(message.id);
                    break;

                case BridgeMessageType.Asset:
                    HandleAsset(message);
                    SendAck(message.id);
                    break;

                default:
                    Debug.LogWarning("[FigmaBridge] Ignoring bridge message with unrecognized type: " + message.type);
                    break;
            }
        }

        private void HandleFullSync(BridgeMessage message, string rawJson)
        {
            if (message.document == null)
            {
                Debug.LogWarning("[FigmaBridge] FULL_SYNC message missing 'document' payload");
                return;
            }

            // Retain the raw MiniJson snapshot (re-parsed independently so we
            // keep an object-model copy suitable for JSON Patch application)
            // for later PATCH re-diffing.
            try
            {
                object rawParsed = MiniJson.Parse(rawJson);
                if (rawParsed is Dictionary<string, object> rawDict &&
                    rawDict.TryGetValue("document", out object rawDocObj) &&
                    rawDocObj is Dictionary<string, object> rawDoc)
                {
                    _rawDocSnapshot = rawDoc;
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Could not retain raw snapshot for FULL_SYNC: " + ex.Message);
            }

            IRDocument doc = message.document;
            EnqueueMainThread(() =>
            {
                CurrentDocument = doc;
                LastSyncUtc = DateTime.UtcNow;
                OnDocumentReceived?.Invoke(doc);
                unityOnDocumentReceived?.Invoke(doc);
            });
        }

        private void HandlePatch(BridgeMessage message)
        {
            if (message.patches == null || message.patches.Count == 0)
            {
                // Nothing changed; nothing to apply.
                return;
            }

            if (_rawDocSnapshot == null)
            {
                Debug.LogWarning("[FigmaBridge] Received PATCH before any FULL_SYNC; requesting full resync");
                SendHello();
                return;
            }

            try
            {
                Dictionary<string, object> patched = JsonPatch.Apply(message.patches, _rawDocSnapshot);
                _rawDocSnapshot = patched;

                // Re-diff at node level: re-parse the patched raw snapshot
                // into a fresh IRDocument. The UI layer (HotReloadDiffer)
                // performs the actual node-level tree diff against the
                // previous VisualElement tree; here we simply produce the
                // updated authoritative document.
                IRDocument updatedDoc = IRDocumentParser.ParseDocument(patched);

                EnqueueMainThread(() =>
                {
                    CurrentDocument = updatedDoc;
                    LastSyncUtc = DateTime.UtcNow;
                    OnPatchApplied?.Invoke(updatedDoc);
                    unityOnPatchApplied?.Invoke(updatedDoc);
                });
            }
            catch (JsonPatchException ex)
            {
                Debug.LogError("[FigmaBridge] Failed to apply JSON Patch: " + ex.Message + "; requesting full resync");
                SendHello();
            }
            catch (IRParseException ex)
            {
                Debug.LogError("[FigmaBridge] Patched document failed to re-parse: " + ex.Message + "; requesting full resync");
                SendHello();
            }
        }

        /// <summary>
        /// Handles an ASSET message. The daemon stores the bytes itself and
        /// forwards only metadata, so the bytes are taken from, in order:
        /// inline base64 (if a sender included it), the daemon's cache file
        /// at asset.localPath (the daemon normally runs on this machine),
        /// then the daemon's HTTP endpoint /assets/{hash}.
        /// </summary>
        private void HandleAsset(BridgeMessage message)
        {
            IRAsset asset = message.asset;
            if (asset == null || string.IsNullOrEmpty(asset.hash))
            {
                Debug.LogWarning("[FigmaBridge] ASSET message missing its 'asset' metadata");
                return;
            }

            byte[] bytes = null;

            if (!string.IsNullOrEmpty(message.dataBase64))
            {
                try
                {
                    bytes = Convert.FromBase64String(message.dataBase64);
                }
                catch (FormatException ex)
                {
                    Debug.LogError("[FigmaBridge] ASSET payload was not valid base64: " + ex.Message);
                }
            }

            if (bytes == null && !string.IsNullOrEmpty(asset.localPath))
            {
                try
                {
                    if (File.Exists(asset.localPath))
                    {
                        bytes = File.ReadAllBytes(asset.localPath);
                    }
                }
                catch (Exception ex)
                {
                    Debug.LogWarning("[FigmaBridge] Could not read asset from '" + asset.localPath + "': " + ex.Message);
                }
            }

            if (bytes == null)
            {
                bytes = DownloadAsset(asset.hash);
            }

            if (bytes == null)
            {
                Debug.LogWarning("[FigmaBridge] No bytes available for asset '" + asset.hash + "'");
                return;
            }

            if (asset.mimeType == "image/webp" || asset.mimeType == "image/svg+xml")
            {
                Debug.LogWarning("[FigmaBridge] Asset '" + asset.hash + "' is " + asset.mimeType +
                                 ", which Texture2D.LoadImage cannot decode; run the daemon without --webp and use PNG/JPEG images");
            }

            string extension = MimeTypeToExtension(asset.mimeType);
            string hash = asset.hash;
            byte[] data = bytes;

            EnqueueMainThread(() =>
            {
                try
                {
                    string dir = Path.Combine(Application.persistentDataPath, AssetsSubfolder);
                    if (!Directory.Exists(dir))
                    {
                        Directory.CreateDirectory(dir);
                    }

                    string filePath = Path.Combine(dir, hash + extension);
                    File.WriteAllBytes(filePath, data);
                    AssetRegistry.Instance.NotifyAssetWritten(hash, filePath, data);
                }
                catch (Exception ex)
                {
                    Debug.LogError("[FigmaBridge] Failed to write asset '" + hash + "': " + ex.Message);
                }
            });
        }

        /// <summary>Fetches an asset's bytes from the daemon's HTTP endpoint. Returns null on failure.</summary>
        private byte[] DownloadAsset(string hash)
        {
            string url = "http://" + host + ":" + port.ToString(System.Globalization.CultureInfo.InvariantCulture) + "/assets/" + hash;
            try
            {
                using (var client = new System.Net.WebClient())
                {
                    return client.DownloadData(url);
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning("[FigmaBridge] Could not download asset from " + url + ": " + ex.Message);
                return null;
            }
        }

        private static string MimeTypeToExtension(string mime)
        {
            if (string.IsNullOrEmpty(mime))
            {
                return ".png";
            }

            switch (mime.ToLowerInvariant())
            {
                case "image/png": return ".png";
                case "image/jpeg": return ".jpg";
                case "image/jpg": return ".jpg";
                case "image/webp": return ".webp";
                case "image/gif": return ".gif";
                case "image/svg+xml": return ".svg";
                default: return ".bin";
            }
        }

        // ------------------------------------------------------------
        // Main-thread marshaling
        // ------------------------------------------------------------

        private void EnqueueMainThread(Action action)
        {
            if (action == null)
            {
                return;
            }
            _mainThreadQueue.Enqueue(action);
        }

        private void SetState(FigmaBridgeConnectionState newState)
        {
            if (State == newState)
            {
                return;
            }
            State = newState;
            OnConnectionStateChanged?.Invoke(newState);
            unityOnConnectionStateChanged?.Invoke(newState);
        }
    }
}
