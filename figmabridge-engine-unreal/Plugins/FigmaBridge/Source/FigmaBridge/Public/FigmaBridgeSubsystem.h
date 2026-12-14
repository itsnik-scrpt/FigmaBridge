#pragma once

#include "CoreMinimal.h"
#include "Containers/Ticker.h"
#include "Dom/JsonObject.h"
#include "Interfaces/IHttpRequest.h"
#include "Subsystems/EngineSubsystem.h"
#include "FigmaBridgeProcedural.h"
#include "FigmaBridgeSubsystem.generated.h"

class IWebSocket;
class UFont;
class UTexture2D;

UENUM(BlueprintType)
enum class EFigmaBridgeConnectionState : uint8
{
	Disconnected,
	Connecting,
	Connected,
	Reconnecting
};

DECLARE_MULTICAST_DELEGATE(FOnFigmaBridgeDocumentChanged);
DECLARE_MULTICAST_DELEGATE_OneParam(FOnFigmaBridgeStateChanged, EFigmaBridgeConnectionState);

/**
 * Connection to the FigmaBridge daemon.
 *
 * Speaks the v1.0.0 WebSocket protocol as an ENGINE client: sends HELLO,
 * answers PING, and keeps the current design document up to date from
 * FULL_SYNC and PATCH messages. Images announced by ASSET messages are
 * loaded as transient textures. Reconnects by itself with a backoff.
 *
 * Everything runs on the game thread.
 */
UCLASS()
class FIGMABRIDGE_API UFigmaBridgeSubsystem : public UEngineSubsystem
{
	GENERATED_BODY()

public:
	virtual void Deinitialize() override;

	/** Connects to a daemon at Host:Port, replacing any existing connection. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge")
	void Connect(const FString& Host, int32 Port);

	/** Connects to the default local daemon, ws://127.0.0.1:4300. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge")
	void ConnectToLocalDaemon();

	UFUNCTION(BlueprintCallable, Category = "FigmaBridge")
	void Disconnect();

	/** Asks the daemon to send the whole document again. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge")
	void RequestFullSync();

	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	EFigmaBridgeConnectionState GetConnectionState() const { return State; }

	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	FString GetEndpoint() const;

	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	FString GetDocumentName() const;

	/** Number of nodes in the current document, 0 if there is none. */
	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	int32 GetNodeCount() const;

	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	int32 GetFullSyncCount() const { return FullSyncCount; }

	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	int32 GetPatchCount() const { return PatchCount; }

	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	int32 GetAssetCount() const { return Textures.Num(); }

	/** The last connection or protocol problem, empty if none. */
	UFUNCTION(BlueprintPure, Category = "FigmaBridge")
	FString GetLastError() const { return LastError; }

	/** The current IR document (see figmabridge-core/src/ir.ts), or null before the first sync. */
	TSharedPtr<FJsonObject> GetDocument() const { return Document; }

	/** Shows a document that did not come from the daemon, such as one saved to disk. */
	void SetDocument(const TSharedPtr<FJsonObject>& NewDocument);

	/** The texture for an image hash, or null while it has not arrived. */
	UTexture2D* FindTexture(const FString& Hash) const;

	/** The encoded PNG or JPEG bytes of an image, as received; null if it has not arrived. */
	const TArray<uint8>* FindAssetBytes(const FString& Hash) const { return AssetBytes.Find(Hash); }

	/**
	 * A font object for the installed font closest to this face, loaded
	 * straight from the system font file; null if the family is not
	 * installed. Meant for the live view; the importer makes real assets.
	 */
	const UObject* ResolveFont(const FString& Family, int32 Weight, bool bItalic);

	/** A transient texture for generated pixels (gradients, shadows), made once per distinct picture. */
	UTexture2D* GetGeneratedTexture(const FFigmaBridgePixels& Pixels);

	/** Bumped whenever a texture is added, so views know to redraw image fills. */
	int32 GetAssetRevision() const { return AssetRevision; }

	/** Fired after the document or its images changed. */
	FOnFigmaBridgeDocumentChanged OnDocumentChanged;

	FOnFigmaBridgeStateChanged OnStateChanged;

private:
	void OpenSocket();
	void CloseSocket();
	void SetState(EFigmaBridgeConnectionState NewState);
	void ScheduleReconnect();
	bool HandleReconnectTick(float DeltaTime);

	void HandleConnected();
	void HandleConnectionError(const FString& Error);
	void HandleClosed(int32 StatusCode, const FString& Reason, bool bWasClean);
	void HandleMessage(const FString& Raw);

	void HandleFullSync(const TSharedPtr<FJsonObject>& Message);
	void HandlePatch(const TSharedPtr<FJsonObject>& Message);
	void HandleAsset(const TSharedPtr<FJsonObject>& Message);
	void HandleAssetDownloaded(FHttpRequestPtr Request, FHttpResponsePtr Response, bool bSucceeded, FString Hash);
	void StoreTexture(const FString& Hash, const TArray<uint8>& Bytes);

	void SendHello();
	void SendSimple(const TCHAR* Type);
	void SendAck(const FString& MessageId);
	void SendJson(const TSharedRef<FJsonObject>& Payload);

	TSharedPtr<IWebSocket> Socket;
	FTSTicker::FDelegateHandle ReconnectHandle;

	FString Host = TEXT("127.0.0.1");
	int32 Port = 4300;
	bool bWantConnection = false;
	int32 ReconnectAttempt = 0;

	EFigmaBridgeConnectionState State = EFigmaBridgeConnectionState::Disconnected;
	FString LastError;

	TSharedPtr<FJsonObject> Document;
	int32 FullSyncCount = 0;
	int32 PatchCount = 0;
	int32 AssetRevision = 0;

	UPROPERTY(Transient)
	TMap<FString, TObjectPtr<UTexture2D>> Textures;

	TMap<FString, TArray<uint8>> AssetBytes;

	UPROPERTY(Transient)
	TMap<FString, TObjectPtr<UTexture2D>> GeneratedTextures;

	/** System font file (path and face index) -> the transient font made for it. */
	UPROPERTY(Transient)
	TMap<FString, TObjectPtr<UFont>> Fonts;
};
