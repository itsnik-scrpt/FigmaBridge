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
#include "AssetRegistry/AssetRegistryModule.h"
#include "Blueprint/WidgetTree.h"
#include "Engine/Texture2D.h"
#include "ImageUtils.h"
#include "EdGraph/EdGraph.h"
#include "K2Node_CustomEvent.h"
#include "Components/Button.h"
#include "Components/ScaleBox.h"
#include "Components/WidgetSwitcher.h"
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
					Buttons += Widget->IsA<UButton>() || Widget->IsA<UUserWidget>() ? 1 : 0;
					Clipping += Widget->GetClipping() == EWidgetClipping::ClipToBounds ? 1 : 0;
				}
				// The design fits the screen: one Scale Box at the root, or a switcher of screens that each fit.
				const UWidget* Root = Imported.WidgetBlueprint->WidgetTree->RootWidget;
				bool bFits = Root && Root->IsA<UScaleBox>();
				if (const UWidgetSwitcher* Screens = Cast<UWidgetSwitcher>(Root))
				{
					bFits = Screens->GetChildrenCount() > 0;
					for (int32 Index = 0; Index < Screens->GetChildrenCount(); ++Index)
					{
						bFits &= Screens->GetChildAt(Index)->IsA<UScaleBox>();
					}
				}
				UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: Widget Blueprint %s: %d widgets, %d buttons, %d clipping, root %s, %s"),
					*Imported.WidgetBlueprint->GetPathName(), Widgets.Num(), Buttons, Clipping,
					bFits ? TEXT("fits to screen") : TEXT("does NOT fit to screen"),
					bCompiled ? TEXT("compiles") : TEXT("does NOT compile"));
				if (!bCompiled || Widgets.Num() == 0 || !bFits)
				{
					++Failures;
				}

				// What the logic turned into, as you would see it in the Blueprint editor.
				auto DescribeGraphs = [](UWidgetBlueprint* Blueprint, TArray<FString>& OutLines) -> int32
				{
					int32 Customs = 0;
					for (UEdGraph* Graph : Blueprint->UbergraphPages)
					{
						TMap<FString, int32> Counts;
						for (UEdGraphNode* Node : Graph->Nodes)
						{
							if (UK2Node_CustomEvent* Custom = Cast<UK2Node_CustomEvent>(Node))
							{
								++Customs;
							}
							Counts.FindOrAdd(Node->GetNodeTitle(ENodeTitleType::ListView).ToString())++;
						}
						FString Line = FString::Printf(TEXT("graph \"%s\":"), *Graph->GetName());
						for (const TPair<FString, int32>& Count : Counts)
						{
							Line += FString::Printf(TEXT(" [%s]x%d"), *Count.Key, Count.Value);
						}
						OutLines.Add(Line);
					}
					return Customs;
				};
				TArray<FString> Lines;
				const int32 CustomEvents = DescribeGraphs(Imported.WidgetBlueprint, Lines);
				for (const FString& Line : Lines)
				{
					UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: %s"), *Line);
				}
				TArray<FName> Variables;
				for (const UWidget* Widget : Widgets)
				{
					if (Widget->bIsVariable)
					{
						Variables.Add(Widget->GetFName());
					}
				}
				UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: variables: %s"), *FString::JoinBy(Variables, TEXT(", "), [](FName Name) { return Name.ToString(); }));

				// -DumpTextures=<folder>: write the generated gradient and shadow textures as PNG files to look at.
				FString DumpFolder;
				if (FParse::Value(*Params, TEXT("DumpTextures="), DumpFolder))
				{
					TArray<FAssetData> Assets;
					FModuleManager::LoadModuleChecked<FAssetRegistryModule>(TEXT("AssetRegistry")).Get()
						.GetAssetsByPath(FName(*(Imported.Folder / TEXT("Textures"))), Assets);
					for (const FAssetData& Asset : Assets)
					{
						UTexture2D* Texture = Cast<UTexture2D>(Asset.GetAsset());
						const FString Name = Asset.AssetName.ToString();
						if (!Texture || !(Name.StartsWith(TEXT("T_G_")) || Name.StartsWith(TEXT("T_S_"))))
						{
							continue;
						}
						TArray64<uint8> Raw;
						Texture->Source.GetMipData(Raw, 0);
						const int32 Width = Texture->Source.GetSizeX();
						const int32 Height = Texture->Source.GetSizeY();
						TArray<FColor> Colors;
						Colors.SetNumUninitialized(Width * Height);
						FMemory::Memcpy(Colors.GetData(), Raw.GetData(), FMath::Min<int64>(Raw.Num(), Colors.Num() * sizeof(FColor)));
						TArray64<uint8> Png;
						FImageUtils::PNGCompressImageArray(Width, Height, TArrayView64<const FColor>(Colors.GetData(), Colors.Num()), Png);
						FFileHelper::SaveArrayToFile(Png, *(DumpFolder / Name + TEXT(".png")));
						UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: wrote %s.png (%dx%d)"), *Name, Width, Height);
					}
				}

				// Import again: names must stay, custom events must not be duplicated.
				TSet<FName> Names;
				for (const UWidget* Widget : Widgets)
				{
					Names.Add(Widget->GetFName());
				}
				const FFigmaBridgeImportResult Again = FFigmaBridgeImporter::Import(*Bridge);
				for (const FString& Warning : Again.Warnings)
				{
					UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: re-import note: %s"), *Warning);
				}
				TArray<UWidget*> WidgetsAgain;
				if (Again.WidgetBlueprint)
				{
					Again.WidgetBlueprint->WidgetTree->GetAllWidgets(WidgetsAgain);
				}
				TArray<FString> LinesAgain;
				const int32 CustomEventsAgain = Again.WidgetBlueprint ? DescribeGraphs(Again.WidgetBlueprint, LinesAgain) : -1;
				int32 Kept = 0;
				for (const UWidget* Widget : WidgetsAgain)
				{
					Kept += Names.Contains(Widget->GetFName()) ? 1 : 0;
				}
				const bool bStable = Again.WidgetBlueprint && Kept == Widgets.Num() && WidgetsAgain.Num() == Widgets.Num() && CustomEventsAgain == CustomEvents && LinesAgain == Lines;
				UE_LOG(LogFigmaBridgeProbe, Display, TEXT("PROBE: re-import: %d of %d widget names kept, custom events %d -> %d, graphs %s"),
					Kept, Widgets.Num(), CustomEvents, CustomEventsAgain, LinesAgain == Lines ? TEXT("identical") : TEXT("DIFFERENT"));
				if (!bStable)
				{
					UE_LOG(LogFigmaBridgeProbe, Error, TEXT("PROBE: FAIL re-import was not stable"));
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
