#include "FigmaBridgeProbeCommandlet.h"

#include "FigmaBridgeImporter.h"
#include "FigmaBridgeJsonPatch.h"
#include "FigmaBridgeSubsystem.h"
#include "FigmaBridgeView.h"

#include "Async/TaskGraphInterfaces.h"
#include "Containers/BackgroundableTicker.h"
#include "Containers/Ticker.h"
#include "Dom/JsonObject.h"
#include "Engine/Engine.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformProcess.h"
#include "HttpManager.h"
#include "HttpModule.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Button.h"
#include "Components/ScaleBox.h"
#include "UObject/StrongObjectPtr.h"
#include "WidgetBlueprint.h"

DEFINE_LOG_CATEGORY_STATIC(LogFigmaBridgeProbe, Log, All);

namespace
{
	/** Runs every { before, patch, after } fixture; returns the number that failed. */
	int32 RunPatchFixtures(const FString& Directory)
	{
		TArray<FString> Files;
		IFileManager::Get().FindFiles(Files, *(Directory / TEXT("*.json")), true, false);
		if (Files.Num() == 0)
		{
			UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: no patch fixtures found in %s"), *Directory);
			return 1;
		}

		int32 Failed = 0;
		for (const FString& File : Files)
		{
			FString Text;
			TSharedPtr<FJsonObject> Fixture;
			const bool bLoaded = FFileHelper::LoadFileToString(Text, *(Directory / File))
				&& FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Fixture) && Fixture.IsValid();

			const TSharedPtr<FJsonValue> Before = bLoaded ? Fixture->TryGetField(TEXT("before")) : nullptr;
			const TSharedPtr<FJsonValue> After = bLoaded ? Fixture->TryGetField(TEXT("after")) : nullptr;
			const TArray<TSharedPtr<FJsonValue>>* Patch = nullptr;
			if (!Before.IsValid() || !After.IsValid() || !Fixture->TryGetArrayField(TEXT("patch"), Patch))
			{
				UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: FAIL %s (not a patch fixture)"), *File);
				++Failed;
				continue;
			}

			TSharedPtr<FJsonValue> Result;
			FString Error;
			if (!FFigmaBridgeJsonPatch::Apply(Before, *Patch, Result, Error))
			{
				UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: FAIL %s (%s)"), *File, *Error);
				++Failed;
			}
			else if (!(*Result == *After))
			{
				UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: FAIL %s (result differs from 'after')"), *File);
				++Failed;
			}
			else
			{
				UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: ok   %s (%d operations)"), *File, Patch->Num());
			}
		}
		UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: patch fixtures: %d of %d passed"), Files.Num() - Failed, Files.Num());
		return Failed;
	}

	/** A commandlet has no engine loop, so drive the tickers the socket and HTTP code rely on. */
	void Pump(float Seconds)
	{
		FTaskGraphInterface::Get().ProcessThreadUntilIdle(ENamedThreads::GameThread);
		FTSTicker::GetCoreTicker().Tick(Seconds);
		FTSBackgroundableTicker::GetCoreTicker().Tick(Seconds);
		FHttpModule::Get().GetHttpManager().Tick(Seconds);
		FPlatformProcess::Sleep(Seconds);
	}
}

int32 UFigmaBridgeProbeCommandlet::Main(const FString& Params)
{
	int32 Failures = 0;

	FString Fixtures;
	if (FParse::Value(*Params, TEXT("Fixtures="), Fixtures))
	{
		Failures += RunPatchFixtures(FPaths::ConvertRelativePathToFull(Fixtures));
	}

	if (FParse::Param(*Params, TEXT("NoConnect")))
	{
		return Failures == 0 ? 0 : 1;
	}

	FString Host = TEXT("127.0.0.1");
	int32 Port = 4300;
	float Seconds = 10.0f;
	FParse::Value(*Params, TEXT("Host="), Host);
	FParse::Value(*Params, TEXT("Port="), Port);
	FParse::Value(*Params, TEXT("Seconds="), Seconds);

	UFigmaBridgeSubsystem* Bridge = GEngine ? GEngine->GetEngineSubsystem<UFigmaBridgeSubsystem>() : nullptr;
	if (!Bridge)
	{
		UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: the FigmaBridge subsystem is not available"));
		return 1;
	}

	UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: connecting to ws://%s:%d (up to %.0f s)"), *Host, Port, Seconds);
	Bridge->Connect(Host, Port);

	bool bConnected = false;
	double SettleUntil = 0.0;
	const double Deadline = FPlatformTime::Seconds() + Seconds;
	while (FPlatformTime::Seconds() < Deadline)
	{
		Pump(0.05f);
		if (!bConnected && Bridge->GetConnectionState() == EFigmaBridgeConnectionState::Connected)
		{
			bConnected = true;
			UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: connected, HELLO sent"));
		}
		// Once a document is here, give its images a moment to follow, then stop.
		if (Bridge->GetDocument().IsValid())
		{
			if (SettleUntil == 0.0)
			{
				SettleUntil = FPlatformTime::Seconds() + 1.5;
			}
			else if (FPlatformTime::Seconds() > SettleUntil)
			{
				break;
			}
		}
	}

	// -Document=<file.json>: use a saved document instead of the daemon's,
	// keeping the images the daemon sent (they are looked up by hash).
	FString DocumentFile;
	if (bConnected && FParse::Value(*Params, TEXT("Document="), DocumentFile))
	{
		FString Text;
		TSharedPtr<FJsonObject> Loaded;
		if (FFileHelper::LoadFileToString(Text, *DocumentFile) && FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Loaded) && Loaded.IsValid())
		{
			Bridge->SetDocument(Loaded);
			UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: using the document in %s"), *DocumentFile);
		}
		else
		{
			UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: FAIL could not read a document from %s"), *DocumentFile);
			++Failures;
		}
	}

	if (!bConnected)
	{
		UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: FAIL could not connect (%s). Is the daemon running?"), *Bridge->GetLastError());
		++Failures;
	}
	else if (Bridge->GetDocument().IsValid())
	{
		UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: document \"%s\": %d nodes, %d full syncs, %d patches, %d images"),
			*Bridge->GetDocumentName(), Bridge->GetNodeCount(), Bridge->GetFullSyncCount(), Bridge->GetPatchCount(), Bridge->GetAssetCount());

		// Build the UMG tree (objects only; nothing is drawn in a commandlet),
		// then refresh again: an unchanged document must reuse what was built.
		const TStrongObjectPtr<UFigmaBridgeView> View(NewObject<UFigmaBridgeView>());
		View->Refresh();
		const int32 Built = View->GetBuiltCount();
		View->Refresh();
		UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: widget tree: built %d node widgets; unchanged refresh built %d, kept %d"),
			Built, View->GetBuiltCount(), View->GetReusedCount());
		if (Built == 0 || View->GetBuiltCount() != 0 || View->GetReusedCount() == 0)
		{
			UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: FAIL the widget tree was not built or not reused"));
			++Failures;
		}

		if (FParse::Param(*Params, TEXT("Import")))
		{
			const FFigmaBridgeImportResult Imported = FFigmaBridgeImporter::Import(*Bridge);
			UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: %s"), *Imported.Describe());
			if (!Imported.WidgetBlueprint)
			{
				++Failures;
			}
			else
			{
				TArray<UWidget*> Widgets;
				Imported.WidgetBlueprint->WidgetTree->GetAllWidgets(Widgets);
				const bool bCompiled = Imported.WidgetBlueprint->Status != BS_Error;
				int32 Buttons = 0;
				int32 Clipping = 0;
				for (const UWidget* Widget : Widgets)
				{
					Buttons += Widget->IsA<UButton>() ? 1 : 0;
					Clipping += Widget->GetClipping() == EWidgetClipping::ClipToBounds ? 1 : 0;
				}
				const UWidget* Root = Imported.WidgetBlueprint->WidgetTree->RootWidget;
				const bool bFits = Root && Root->IsA<UScaleBox>();
				UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: Widget Blueprint %s: %d widgets, %d buttons, %d clipping, root %s, %s"),
					*Imported.WidgetBlueprint->GetPathName(), Widgets.Num(), Buttons, Clipping,
					bFits ? TEXT("fits to screen") : TEXT("does NOT fit to screen"),
					bCompiled ? TEXT("compiles") : TEXT("does NOT compile"));
				if (!bCompiled || Widgets.Num() == 0 || !bFits)
				{
					++Failures;
				}
			}
		}
	}
	else
	{
		UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: connected, but the daemon has no design yet (run the Figma plugin or `npm run demo`)"));
	}

	Bridge->Disconnect();
	Pump(0.1f);

	UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: %s"), Failures == 0 ? TEXT("PASSED") : TEXT("FAILED"));
	return Failures == 0 ? 0 : 1;
}
