#include "FigmaBridgeSubsystem.h"

#include "FigmaBridgeFontLibrary.h"
#include "FigmaBridgeJsonPatch.h"
#include "FigmaBridgeModule.h"

#include "Engine/Font.h"
#include "Engine/Texture2D.h"
#include "Fonts/CompositeFont.h"
#include "HttpModule.h"
#include "IWebSocket.h"
#include "ImageUtils.h"
#include "Interfaces/IHttpResponse.h"
#include "Misc/Base64.h"
#include "Misc/FileHelper.h"
#include "Misc/Guid.h"
#include "Modules/ModuleManager.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "WebSocketsModule.h"

namespace
{
	const TCHAR* ProtocolVersion = TEXT("1.0.0");

	/** A design with many embedded vectors can be several megabytes of JSON. */
	const uint64 MaxTextMessageBytes = 256ull * 1024ull * 1024ull;

	int32 CountNodes(const TSharedPtr<FJsonObject>& Node)
	{
		if (!Node.IsValid())
		{
			return 0;
		}
		int32 Count = 1;
		const TArray<TSharedPtr<FJsonValue>>* Children = nullptr;
		if (Node->TryGetArrayField(TEXT("children"), Children))
		{
			for (const TSharedPtr<FJsonValue>& Child : *Children)
			{
				if (Child.IsValid() && Child->Type == EJson::Object)
				{
					Count += CountNodes(Child->AsObject());
				}
			}
		}
		return Count;
	}
}

void UFigmaBridgeSubsystem::Deinitialize()
{
	Disconnect();
	Super::Deinitialize();
}

void UFigmaBridgeSubsystem::Connect(const FString& InHost, int32 InPort)
{
	CloseSocket();
	Host = InHost.IsEmpty() ? FString(TEXT("127.0.0.1")) : InHost;
	Port = InPort > 0 ? InPort : 4300;
	bWantConnection = true;
	ReconnectAttempt = 0;
	LastError.Reset();
	OpenSocket();
}

void UFigmaBridgeSubsystem::ConnectToLocalDaemon()
{
	Connect(TEXT("127.0.0.1"), 4300);
}

void UFigmaBridgeSubsystem::Disconnect()
{
	bWantConnection = false;
	CloseSocket();
	SetState(EFigmaBridgeConnectionState::Disconnected);
}

void UFigmaBridgeSubsystem::RequestFullSync()
{
	// The daemon answers a repeated HELLO from an engine with the latest document.
	SendHello();
}

FString UFigmaBridgeSubsystem::GetEndpoint() const
{
	return FString::Printf(TEXT("ws://%s:%d"), *Host, Port);
}

FString UFigmaBridgeSubsystem::GetDocumentName() const
{
	FString Name;
	if (Document.IsValid())
	{
		Document->TryGetStringField(TEXT("name"), Name);
	}
	return Name;
}

int32 UFigmaBridgeSubsystem::GetNodeCount() const
{
	const TSharedPtr<FJsonObject>* Root = nullptr;
	if (Document.IsValid() && Document->TryGetObjectField(TEXT("root"), Root))
	{
		return CountNodes(*Root);
	}
	return 0;
}

void UFigmaBridgeSubsystem::SetDocument(const TSharedPtr<FJsonObject>& NewDocument)
{
	Document = NewDocument;
	OnDocumentChanged.Broadcast();
}

UTexture2D* UFigmaBridgeSubsystem::GetGeneratedTexture(const FFigmaBridgePixels& Pixels)
{
	if (const TObjectPtr<UTexture2D>* Existing = GeneratedTextures.Find(Pixels.Key))
	{
		return Existing->Get();
	}
	if (Pixels.Width <= 0 || Pixels.Height <= 0 || Pixels.Pixels.Num() != Pixels.Width * Pixels.Height)
	{
		return nullptr;
	}
	UTexture2D* Texture = UTexture2D::CreateTransient(Pixels.Width, Pixels.Height, PF_B8G8R8A8);
	if (!Texture)
	{
		return nullptr;
	}
	Texture->SRGB = true;
	Texture->LODGroup = TEXTUREGROUP_UI;
	Texture->Filter = TF_Bilinear;
	void* Data = Texture->GetPlatformData()->Mips[0].BulkData.Lock(LOCK_READ_WRITE);
	FMemory::Memcpy(Data, Pixels.Pixels.GetData(), Pixels.Pixels.Num() * sizeof(FColor));
	Texture->GetPlatformData()->Mips[0].BulkData.Unlock();
	Texture->UpdateResource();
	GeneratedTextures.Add(Pixels.Key, Texture);
	return Texture;
}

UTexture2D* UFigmaBridgeSubsystem::FindTexture(const FString& Hash) const
{
	const TObjectPtr<UTexture2D>* Found = Textures.Find(Hash);
	return Found ? Found->Get() : nullptr;
}

const UObject* UFigmaBridgeSubsystem::ResolveFont(const FString& Family, int32 Weight, bool bItalic)
{
	FFigmaBridgeFontFile File;
	if (!FFigmaBridgeFontLibrary::FindSystemFont(Family, Weight, bItalic, File))
	{
		return nullptr;
	}

	// One font object per file, made once and never changed afterwards, so
	// Slate's font cache never sees a composite font change under it.
	const FString Key = FString::Printf(TEXT("%s#%d"), *File.Path, File.SubFaceIndex);
	if (const TObjectPtr<UFont>* Existing = Fonts.Find(Key))
	{
		return Existing->Get();
	}

	UFont* Font = NewObject<UFont>(this);
	Font->FontCacheType = EFontCacheType::Runtime;
	FTypefaceEntry& Entry = Font->CompositeFont.DefaultTypeface.Fonts.AddDefaulted_GetRef();
	Entry.Name = TEXT("Default");
	Entry.Font = FFontData(File.Path, EFontHinting::Default, EFontLoadingPolicy::LazyLoad, File.SubFaceIndex);
	Fonts.Add(Key, Font);
	return Font;
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

void UFigmaBridgeSubsystem::OpenSocket()
{
	FModuleManager::Get().LoadModuleChecked<FWebSocketsModule>(TEXT("WebSockets"));

	SetState(ReconnectAttempt == 0 ? EFigmaBridgeConnectionState::Connecting : EFigmaBridgeConnectionState::Reconnecting);

	Socket = FWebSocketsModule::Get().CreateWebSocket(GetEndpoint() + TEXT("/"), TEXT("ws"));
	Socket->SetTextMessageMemoryLimit(MaxTextMessageBytes);
	Socket->OnConnected().AddUObject(this, &UFigmaBridgeSubsystem::HandleConnected);
	Socket->OnConnectionError().AddUObject(this, &UFigmaBridgeSubsystem::HandleConnectionError);
	Socket->OnClosed().AddUObject(this, &UFigmaBridgeSubsystem::HandleClosed);
	Socket->OnMessage().AddUObject(this, &UFigmaBridgeSubsystem::HandleMessage);
	Socket->Connect();
}

void UFigmaBridgeSubsystem::CloseSocket()
{
	if (ReconnectHandle.IsValid())
	{
		FTSTicker::GetCoreTicker().RemoveTicker(ReconnectHandle);
		ReconnectHandle.Reset();
	}
	if (Socket.IsValid())
	{
		// Unbind first so a late callback from this socket cannot reach us.
		Socket->OnConnected().RemoveAll(this);
		Socket->OnConnectionError().RemoveAll(this);
		Socket->OnClosed().RemoveAll(this);
		Socket->OnMessage().RemoveAll(this);
		if (Socket->IsConnected())
		{
			Socket->Close();
		}
		Socket.Reset();
	}
}

void UFigmaBridgeSubsystem::SetState(EFigmaBridgeConnectionState NewState)
{
	if (State != NewState)
	{
		State = NewState;
		OnStateChanged.Broadcast(State);
	}
}

void UFigmaBridgeSubsystem::ScheduleReconnect()
{
	CloseSocket();
	if (!bWantConnection)
	{
		SetState(EFigmaBridgeConnectionState::Disconnected);
		return;
	}
	SetState(EFigmaBridgeConnectionState::Reconnecting);
	++ReconnectAttempt;
	const float Delay = FMath::Min(0.5f * FMath::Pow(2.0f, static_cast<float>(FMath::Min(ReconnectAttempt - 1, 8))), 10.0f);
	ReconnectHandle = FTSTicker::GetCoreTicker().AddTicker(
		FTickerDelegate::CreateUObject(this, &UFigmaBridgeSubsystem::HandleReconnectTick), Delay);
}

bool UFigmaBridgeSubsystem::HandleReconnectTick(float DeltaTime)
{
	ReconnectHandle.Reset();
	if (bWantConnection)
	{
		OpenSocket();
	}
	return false; // one-shot
}

void UFigmaBridgeSubsystem::HandleConnected()
{
	UE_LOG(LogFigmaBridge, Log, TEXT("Connected to the daemon at %s"), *GetEndpoint());
	ReconnectAttempt = 0;
	LastError.Reset();
	SetState(EFigmaBridgeConnectionState::Connected);
	SendHello();
}

void UFigmaBridgeSubsystem::HandleConnectionError(const FString& Error)
{
	// Only the first failure of a run is logged; the retries stay quiet.
	if (ReconnectAttempt == 0)
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("Could not reach the daemon at %s: %s. Retrying in the background."), *GetEndpoint(), *Error);
	}
	LastError = Error;
	ScheduleReconnect();
}

void UFigmaBridgeSubsystem::HandleClosed(int32 StatusCode, const FString& Reason, bool bWasClean)
{
	UE_LOG(LogFigmaBridge, Log, TEXT("Connection to the daemon closed (%d %s)"), StatusCode, *Reason);
	if (!Reason.IsEmpty())
	{
		LastError = Reason;
	}
	ScheduleReconnect();
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

void UFigmaBridgeSubsystem::HandleMessage(const FString& Raw)
{
	TSharedPtr<FJsonObject> Message;
	const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Raw);
	if (!FJsonSerializer::Deserialize(Reader, Message) || !Message.IsValid())
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("Ignoring a message that is not a JSON object"));
		return;
	}

	FString Type, Id;
	Message->TryGetStringField(TEXT("type"), Type);
	Message->TryGetStringField(TEXT("id"), Id);

	if (Type == TEXT("PING"))
	{
		SendSimple(TEXT("PONG"));
	}
	else if (Type == TEXT("FULL_SYNC"))
	{
		HandleFullSync(Message);
		SendAck(Id);
	}
	else if (Type == TEXT("PATCH"))
	{
		HandlePatch(Message);
		SendAck(Id);
	}
	else if (Type == TEXT("ASSET"))
	{
		HandleAsset(Message);
		SendAck(Id);
	}
	else if (Type == TEXT("ACK"))
	{
		bool bOk = true;
		FString Error;
		if (Message->TryGetBoolField(TEXT("ok"), bOk) && !bOk)
		{
			Message->TryGetStringField(TEXT("error"), Error);
			LastError = Error;
			UE_LOG(LogFigmaBridge, Warning, TEXT("The daemon rejected a message: %s"), *Error);
		}
	}
	// PONG and anything unknown need no answer.
}

void UFigmaBridgeSubsystem::HandleFullSync(const TSharedPtr<FJsonObject>& Message)
{
	const TSharedPtr<FJsonObject>* NewDocument = nullptr;
	if (!Message->TryGetObjectField(TEXT("document"), NewDocument) || !NewDocument->IsValid())
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("FULL_SYNC without a document"));
		return;
	}
	Document = *NewDocument;
	++FullSyncCount;
	UE_LOG(LogFigmaBridge, Log, TEXT("FULL_SYNC: \"%s\", %d nodes"), *GetDocumentName(), GetNodeCount());
	OnDocumentChanged.Broadcast();
}

void UFigmaBridgeSubsystem::HandlePatch(const TSharedPtr<FJsonObject>& Message)
{
	const TArray<TSharedPtr<FJsonValue>>* Operations = nullptr;
	if (!Message->TryGetArrayField(TEXT("patches"), Operations) || Operations->Num() == 0)
	{
		return;
	}

	FString DocumentId, CurrentId;
	Message->TryGetStringField(TEXT("documentId"), DocumentId);
	if (Document.IsValid())
	{
		Document->TryGetStringField(TEXT("documentId"), CurrentId);
	}
	if (!Document.IsValid() || CurrentId != DocumentId)
	{
		UE_LOG(LogFigmaBridge, Log, TEXT("PATCH for a document we do not hold; asking for a full sync"));
		SendHello();
		return;
	}

	TSharedPtr<FJsonValue> Patched;
	FString Error;
	if (!FFigmaBridgeJsonPatch::Apply(MakeShared<FJsonValueObject>(Document), *Operations, Patched, Error)
		|| !Patched.IsValid() || Patched->Type != EJson::Object)
	{
		LastError = FString::Printf(TEXT("PATCH did not apply (%s)"), *Error);
		UE_LOG(LogFigmaBridge, Warning, TEXT("%s; asking for a full sync"), *LastError);
		SendHello();
		return;
	}

	Document = Patched->AsObject();
	++PatchCount;
	UE_LOG(LogFigmaBridge, Verbose, TEXT("PATCH: %d operations"), Operations->Num());
	OnDocumentChanged.Broadcast();
}

void UFigmaBridgeSubsystem::HandleAsset(const TSharedPtr<FJsonObject>& Message)
{
	const TSharedPtr<FJsonObject>* Asset = nullptr;
	FString Hash, Type;
	if (!Message->TryGetObjectField(TEXT("asset"), Asset) || !(*Asset)->TryGetStringField(TEXT("hash"), Hash) || Hash.IsEmpty())
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("ASSET without a hash"));
		return;
	}
	(*Asset)->TryGetStringField(TEXT("type"), Type);
	if (Type != TEXT("PNG") && Type != TEXT("JPEG"))
	{
		// SVG, WebP, KTX2 and fonts cannot be decoded into a texture here.
		UE_LOG(LogFigmaBridge, Verbose, TEXT("Skipping %s asset %s"), *Type, *Hash);
		return;
	}

	// Bytes come from, in order: the message itself, the daemon's cache file
	// (it normally runs on this machine), then the daemon's HTTP endpoint.
	TArray<uint8> Bytes;
	FString Inline, LocalPath;
	if (Message->TryGetStringField(TEXT("dataBase64"), Inline) && !Inline.IsEmpty())
	{
		FBase64::Decode(Inline, Bytes);
	}
	if (Bytes.Num() == 0 && (*Asset)->TryGetStringField(TEXT("localPath"), LocalPath) && !LocalPath.IsEmpty())
	{
		FFileHelper::LoadFileToArray(Bytes, *LocalPath, FILEREAD_Silent);
	}
	if (Bytes.Num() > 0)
	{
		StoreTexture(Hash, Bytes);
		return;
	}

	const TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Request = FHttpModule::Get().CreateRequest();
	Request->SetVerb(TEXT("GET"));
	Request->SetURL(FString::Printf(TEXT("http://%s:%d/assets/%s"), *Host, Port, *Hash));
	Request->OnProcessRequestComplete().BindUObject(this, &UFigmaBridgeSubsystem::HandleAssetDownloaded, Hash);
	Request->ProcessRequest();
}

void UFigmaBridgeSubsystem::HandleAssetDownloaded(FHttpRequestPtr Request, FHttpResponsePtr Response, bool bSucceeded, FString Hash)
{
	if (!bSucceeded || !Response.IsValid() || Response->GetResponseCode() != 200)
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("Could not download asset %s from the daemon"), *Hash);
		return;
	}
	StoreTexture(Hash, Response->GetContent());
}

void UFigmaBridgeSubsystem::StoreTexture(const FString& Hash, const TArray<uint8>& Bytes)
{
	UTexture2D* Texture = FImageUtils::ImportBufferAsTexture2D(Bytes);
	if (!Texture)
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("Asset %s could not be decoded as an image"), *Hash);
		return;
	}
	// Pictures are drawn at any size in the UI: no streaming, no mip chain.
	Texture->LODGroup = TEXTUREGROUP_UI;
	Texture->NeverStream = true;
	Texture->SRGB = true;
	Texture->UpdateResource();

	Textures.Add(Hash, Texture);
	AssetBytes.Add(Hash, Bytes);
	++AssetRevision;
	OnDocumentChanged.Broadcast();
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

void UFigmaBridgeSubsystem::SendHello()
{
	const TSharedRef<FJsonObject> Payload = MakeShared<FJsonObject>();
	Payload->SetStringField(TEXT("type"), TEXT("HELLO"));
	Payload->SetStringField(TEXT("clientType"), TEXT("ENGINE"));
	Payload->SetStringField(TEXT("clientName"), TEXT("Unreal Engine"));
	Payload->SetStringField(TEXT("protocolVersion"), ProtocolVersion);
	SendJson(Payload);
}

void UFigmaBridgeSubsystem::SendSimple(const TCHAR* Type)
{
	const TSharedRef<FJsonObject> Payload = MakeShared<FJsonObject>();
	Payload->SetStringField(TEXT("type"), Type);
	SendJson(Payload);
}

void UFigmaBridgeSubsystem::SendAck(const FString& MessageId)
{
	const TSharedRef<FJsonObject> Payload = MakeShared<FJsonObject>();
	Payload->SetStringField(TEXT("type"), TEXT("ACK"));
	Payload->SetStringField(TEXT("messageId"), MessageId);
	Payload->SetBoolField(TEXT("ok"), true);
	SendJson(Payload);
}

void UFigmaBridgeSubsystem::SendJson(const TSharedRef<FJsonObject>& Payload)
{
	if (!Socket.IsValid() || !Socket->IsConnected())
	{
		return;
	}
	Payload->SetStringField(TEXT("id"), FGuid::NewGuid().ToString(EGuidFormats::DigitsWithHyphensLower));
	Payload->SetNumberField(TEXT("timestamp"), static_cast<double>(FDateTime::UtcNow().ToUnixTimestamp()) * 1000.0);

	FString Text;
	const TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer =
		TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text);
	FJsonSerializer::Serialize(Payload, Writer);
	Socket->Send(Text);
}
