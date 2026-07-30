using System;
using System.Collections.Generic;
using System.Text;
using FigmaBridge.IR;
using FigmaBridge.Net;
using UnityEditor;
using UnityEngine;

namespace FigmaBridge.Editor
{
    /// <summary>
    /// Editor window providing connection controls, status, a tree preview,
    /// and a "Force Full Sync" action for the FigmaBridge receiver. Accessed
    /// via Window/FigmaBridge/Receiver.
    /// </summary>
    public class FigmaBridgeWindow : EditorWindow
    {
        private const string ReceiverGameObjectName = "FigmaBridgeReceiver";

        private string _host = "127.0.0.1";
        private int _port = 4300;
        private Vector2 _treeScroll;
        private FigmaBridgeReceiver _boundReceiver;
        private string _lastError;

        [MenuItem("Window/FigmaBridge/Receiver")]
        public static void ShowWindow()
        {
            FigmaBridgeWindow window = GetWindow<FigmaBridgeWindow>();
            window.titleContent = new GUIContent("FigmaBridge Receiver");
            window.minSize = new Vector2(320, 400);
            window.Show();
        }

        private void OnEnable()
        {
            EditorApplication.update += OnEditorUpdate;
            TryBindExistingReceiver();
        }

        private void OnDisable()
        {
            EditorApplication.update -= OnEditorUpdate;
            UnbindReceiver();
        }

        private void OnEditorUpdate()
        {
            // Keep the window repainting so status/timestamps stay live
            // while play mode (or edit-mode background threads) update the
            // receiver's connection state.
            if (_boundReceiver != null)
            {
                Repaint();
            }
        }

        private void TryBindExistingReceiver()
        {
            var existing = UnityEngine.Object.FindObjectOfType<FigmaBridgeReceiver>();
            if (existing != null)
            {
                BindReceiver(existing);
            }
        }

        private void BindReceiver(FigmaBridgeReceiver receiver)
        {
            UnbindReceiver();
            _boundReceiver = receiver;
            if (_boundReceiver != null)
            {
                _host = _boundReceiver.host;
                _port = _boundReceiver.port;
            }
        }

        private void UnbindReceiver()
        {
            _boundReceiver = null;
        }

        private void OnGUI()
        {
            DrawConnectionControls();
            EditorGUILayout.Space();
            DrawStatus();
            EditorGUILayout.Space();
            DrawTreePreview();
        }

        private void DrawConnectionControls()
        {
            EditorGUILayout.LabelField("Connection", EditorStyles.boldLabel);

            using (new EditorGUILayout.HorizontalScope())
            {
                EditorGUILayout.PrefixLabel("Host");
                _host = EditorGUILayout.TextField(_host);
            }

            using (new EditorGUILayout.HorizontalScope())
            {
                EditorGUILayout.PrefixLabel("Port");
                _port = EditorGUILayout.IntField(_port);
            }

            if (_boundReceiver == null)
            {
                EditorGUILayout.HelpBox(
                    "No FigmaBridgeReceiver found in the open scene. Click 'Create Receiver' to add one.",
                    MessageType.Info);

                if (GUILayout.Button("Create Receiver"))
                {
                    CreateReceiverInScene();
                }
                return;
            }

            using (new EditorGUILayout.HorizontalScope())
            {
                if (GUILayout.Button("Apply Host/Port"))
                {
                    ApplyHostPort();
                }

                GUI.enabled = _boundReceiver.State == FigmaBridgeConnectionState.Disconnected;
                if (GUILayout.Button("Connect"))
                {
                    Connect();
                }
                GUI.enabled = _boundReceiver.State != FigmaBridgeConnectionState.Disconnected;
                if (GUILayout.Button("Disconnect"))
                {
                    Disconnect();
                }
                GUI.enabled = true;
            }

            if (GUILayout.Button("Force Full Sync"))
            {
                ForceFullSync();
            }

            if (!string.IsNullOrEmpty(_lastError))
            {
                EditorGUILayout.HelpBox(_lastError, MessageType.Error);
            }
        }

        private void CreateReceiverInScene()
        {
            try
            {
                var existing = UnityEngine.Object.FindObjectOfType<FigmaBridgeReceiver>();
                if (existing != null)
                {
                    BindReceiver(existing);
                    return;
                }

                var go = new GameObject(ReceiverGameObjectName);
                var receiver = go.AddComponent<FigmaBridgeReceiver>();
                receiver.host = _host;
                receiver.port = _port;
                Undo.RegisterCreatedObjectUndo(go, "Create FigmaBridge Receiver");
                Selection.activeGameObject = go;
                BindReceiver(receiver);
                _lastError = null;
            }
            catch (Exception ex)
            {
                _lastError = "Failed to create receiver GameObject: " + ex.Message;
                Debug.LogError("[FigmaBridge] " + _lastError);
            }
        }

        private void ApplyHostPort()
        {
            if (_boundReceiver == null)
            {
                return;
            }

            try
            {
                _boundReceiver.host = _host;
                _boundReceiver.port = _port;
                EditorUtility.SetDirty(_boundReceiver);
                _lastError = null;
            }
            catch (Exception ex)
            {
                _lastError = "Failed to apply host/port: " + ex.Message;
                Debug.LogError("[FigmaBridge] " + _lastError);
            }
        }

        private void Connect()
        {
            if (_boundReceiver == null)
            {
                return;
            }

            try
            {
                ApplyHostPort();
                _boundReceiver.Connect();
                _lastError = null;
            }
            catch (Exception ex)
            {
                _lastError = "Failed to connect: " + ex.Message;
                Debug.LogError("[FigmaBridge] " + _lastError);
            }
        }

        private void Disconnect()
        {
            if (_boundReceiver == null)
            {
                return;
            }

            try
            {
                _boundReceiver.Disconnect();
                _lastError = null;
            }
            catch (Exception ex)
            {
                _lastError = "Failed to disconnect: " + ex.Message;
                Debug.LogError("[FigmaBridge] " + _lastError);
            }
        }

        private void ForceFullSync()
        {
            if (_boundReceiver == null)
            {
                return;
            }

            try
            {
                _boundReceiver.RequestFullSync();
                _lastError = null;
            }
            catch (Exception ex)
            {
                _lastError = "Failed to request full sync: " + ex.Message;
                Debug.LogError("[FigmaBridge] " + _lastError);
            }
        }

        private void DrawStatus()
        {
            EditorGUILayout.LabelField("Status", EditorStyles.boldLabel);

            if (_boundReceiver == null)
            {
                EditorGUILayout.LabelField("State", "No receiver bound");
                return;
            }

            EditorGUILayout.LabelField("State", _boundReceiver.State.ToString());

            string lastSyncText = _boundReceiver.LastSyncUtc == DateTime.MinValue
                ? "never"
                : _boundReceiver.LastSyncUtc.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss");
            EditorGUILayout.LabelField("Last Sync", lastSyncText);

            IRDocument doc = _boundReceiver.CurrentDocument;
            EditorGUILayout.LabelField("Document", doc != null ? (string.IsNullOrEmpty(doc.name) ? doc.documentId : doc.name) : "(none)");
        }

        private void DrawTreePreview()
        {
            EditorGUILayout.LabelField("Tree Preview", EditorStyles.boldLabel);

            IRDocument doc = _boundReceiver != null ? _boundReceiver.CurrentDocument : null;
            if (doc == null || doc.root == null)
            {
                EditorGUILayout.HelpBox("No document received yet.", MessageType.None);
                return;
            }

            using (var scroll = new EditorGUILayout.ScrollViewScope(_treeScroll, GUILayout.Height(240)))
            {
                _treeScroll = scroll.scrollPosition;
                DrawNodeRecursive(doc.root, 0);
            }
        }

        private void DrawNodeRecursive(IRNode node, int depth)
        {
            if (node == null)
            {
                return;
            }

            var sb = new StringBuilder();
            sb.Append(new string(' ', depth * 2));
            sb.Append(string.IsNullOrEmpty(node.name) ? node.id : node.name);
            sb.Append("  [").Append(node.type).Append("]");
            if (!node.visible)
            {
                sb.Append("  (hidden)");
            }

            EditorGUILayout.LabelField(sb.ToString());

            if (node.children == null)
            {
                return;
            }

            foreach (IRNode child in node.children)
            {
                DrawNodeRecursive(child, depth + 1);
            }
        }
    }
}
