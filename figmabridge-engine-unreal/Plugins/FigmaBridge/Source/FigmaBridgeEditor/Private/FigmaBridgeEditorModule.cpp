#include "CoreMinimal.h"

#include "FigmaBridgeImporter.h"
#include "FigmaBridgeSubsystem.h"
#include "FigmaBridgeView.h"

#include "Editor.h"
#include "Engine/Engine.h"
#include "Framework/Notifications/NotificationManager.h"
#include "Subsystems/AssetEditorSubsystem.h"
#include "WidgetBlueprint.h"
#include "Widgets/Notifications/SNotificationList.h"
#include "Framework/Docking/TabManager.h"
#include "Modules/ModuleManager.h"
#include "Styling/AppStyle.h"
#include "UObject/StrongObjectPtr.h"
#include "Widgets/Docking/SDockTab.h"
#include "Widgets/Input/SButton.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SBox.h"
#include "Widgets/Layout/SScaleBox.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/SCompoundWidget.h"
#include "Widgets/Text/STextBlock.h"
#include "WorkspaceMenuStructure.h"
#include "WorkspaceMenuStructureModule.h"

#define LOCTEXT_NAMESPACE "FigmaBridgeEditor"

namespace
{
	const FName FigmaBridgeTabId(TEXT("FigmaBridge"));

	UFigmaBridgeSubsystem* GetBridge()
	{
		return GEngine ? GEngine->GetEngineSubsystem<UFigmaBridgeSubsystem>() : nullptr;
	}
}

/** The FigmaBridge tab: connection status and controls above a live, scaled-to-fit view of the design. */
class SFigmaBridgePanel : public SCompoundWidget
{
public:
	SLATE_BEGIN_ARGS(SFigmaBridgePanel) {}
	SLATE_END_ARGS()

	void Construct(const FArguments& InArgs)
	{
		View.Reset(NewObject<UFigmaBridgeView>());

		if (UFigmaBridgeSubsystem* Bridge = GetBridge())
		{
			if (Bridge->GetConnectionState() == EFigmaBridgeConnectionState::Disconnected)
			{
				Bridge->ConnectToLocalDaemon();
			}
		}

		ChildSlot
		[
			SNew(SVerticalBox)

			+ SVerticalBox::Slot().AutoHeight().Padding(8.0f)
			[
				SNew(SHorizontalBox)

				+ SHorizontalBox::Slot().FillWidth(1.0f).VAlign(VAlign_Center)
				[
					SNew(STextBlock).Text(this, &SFigmaBridgePanel::GetStatusText)
				]

				+ SHorizontalBox::Slot().AutoWidth().Padding(4.0f, 0.0f)
				[
					SNew(SButton)
					.Text(this, &SFigmaBridgePanel::GetConnectText)
					.OnClicked(this, &SFigmaBridgePanel::HandleConnectClicked)
				]

				+ SHorizontalBox::Slot().AutoWidth().Padding(4.0f, 0.0f)
				[
					SNew(SButton)
					.Text(LOCTEXT("Import", "Import to project"))
					.ToolTipText(LOCTEXT("ImportTip", "Save the design as a Widget Blueprint, with its images as UI textures and its fonts as font assets, under /Game/FigmaBridge."))
					.IsEnabled_Lambda([]() { const UFigmaBridgeSubsystem* Bridge = GetBridge(); return Bridge && Bridge->GetDocument().IsValid(); })
					.OnClicked(this, &SFigmaBridgePanel::HandleImportClicked)
				]

				+ SHorizontalBox::Slot().AutoWidth().Padding(4.0f, 0.0f)
				[
					SNew(SButton)
					.Text(LOCTEXT("Resync", "Request full sync"))
					.ToolTipText(LOCTEXT("ResyncTip", "Ask the daemon to send the whole design again."))
					.OnClicked(this, &SFigmaBridgePanel::HandleResyncClicked)
				]
			]

			+ SVerticalBox::Slot().AutoHeight().Padding(8.0f, 0.0f, 8.0f, 8.0f)
			[
				SNew(STextBlock)
				.Text(this, &SFigmaBridgePanel::GetDetailText)
				.ColorAndOpacity(FSlateColor::UseSubduedForeground())
			]

			+ SVerticalBox::Slot().FillHeight(1.0f)
			[
				SNew(SBorder)
				.BorderImage(FAppStyle::GetBrush("Brushes.Recessed"))
				.Padding(16.0f)
				[
					SNew(SScaleBox)
					.Stretch(EStretch::ScaleToFit)
					.StretchDirection(EStretchDirection::DownOnly)
					.HAlign(HAlign_Center)
					.VAlign(VAlign_Center)
					[
						View->TakeWidget()
					]
				]
			]
		];
	}

	virtual ~SFigmaBridgePanel() override
	{
		if (View.IsValid())
		{
			View->ReleaseSlate();
		}
	}

private:
	FText GetStatusText() const
	{
		const UFigmaBridgeSubsystem* Bridge = GetBridge();
		if (!Bridge)
		{
			return LOCTEXT("NoBridge", "FigmaBridge is not available");
		}
		const FText Endpoint = FText::FromString(Bridge->GetEndpoint());
		switch (Bridge->GetConnectionState())
		{
		case EFigmaBridgeConnectionState::Connected:
			return FText::Format(LOCTEXT("Connected", "Connected to {0}"), Endpoint);
		case EFigmaBridgeConnectionState::Connecting:
			return FText::Format(LOCTEXT("Connecting", "Connecting to {0}…"), Endpoint);
		case EFigmaBridgeConnectionState::Reconnecting:
			return FText::Format(LOCTEXT("Reconnecting", "Waiting for the daemon at {0}. Start it with: npm run start:daemon"), Endpoint);
		default:
			return LOCTEXT("Disconnected", "Disconnected");
		}
	}

	FText GetDetailText() const
	{
		const UFigmaBridgeSubsystem* Bridge = GetBridge();
		if (!Bridge || !Bridge->GetDocument().IsValid())
		{
			return LOCTEXT("NoDocument", "No design yet. Run the FigmaBridge plugin in Figma, or `npm run demo`.");
		}
		return FText::Format(
			LOCTEXT("Detail", "{0} · {1} nodes · {2} full syncs · {3} patches · {4} images · last update built {5} widgets, kept {6}"),
			FText::FromString(Bridge->GetDocumentName()),
			FText::AsNumber(Bridge->GetNodeCount()),
			FText::AsNumber(Bridge->GetFullSyncCount()),
			FText::AsNumber(Bridge->GetPatchCount()),
			FText::AsNumber(Bridge->GetAssetCount()),
			FText::AsNumber(View.IsValid() ? View->GetBuiltCount() : 0),
			FText::AsNumber(View.IsValid() ? View->GetReusedCount() : 0));
	}

	FText GetConnectText() const
	{
		const UFigmaBridgeSubsystem* Bridge = GetBridge();
		return Bridge && Bridge->GetConnectionState() != EFigmaBridgeConnectionState::Disconnected
			? LOCTEXT("Disconnect", "Disconnect")
			: LOCTEXT("Connect", "Connect");
	}

	FReply HandleConnectClicked()
	{
		if (UFigmaBridgeSubsystem* Bridge = GetBridge())
		{
			if (Bridge->GetConnectionState() == EFigmaBridgeConnectionState::Disconnected)
			{
				Bridge->ConnectToLocalDaemon();
			}
			else
			{
				Bridge->Disconnect();
			}
		}
		return FReply::Handled();
	}

	FReply HandleImportClicked()
	{
		UFigmaBridgeSubsystem* Bridge = GetBridge();
		if (!Bridge)
		{
			return FReply::Handled();
		}
		const FFigmaBridgeImportResult Result = FFigmaBridgeImporter::Import(*Bridge);

		FNotificationInfo Info(FText::FromString(Result.Describe()));
		Info.ExpireDuration = 8.0f;
		Info.bUseSuccessFailIcons = true;
		FSlateNotificationManager::Get().AddNotification(Info)->SetCompletionState(
			Result.WidgetBlueprint ? SNotificationItem::CS_Success : SNotificationItem::CS_Fail);

		if (Result.WidgetBlueprint && GEditor)
		{
			// Show the new assets, and open the widget for editing.
			UObject* Asset = Result.WidgetBlueprint;
			TArray<UObject*> Assets;
			Assets.Add(Asset);
			GEditor->SyncBrowserToObjects(Assets);
			if (UAssetEditorSubsystem* Editors = GEditor->GetEditorSubsystem<UAssetEditorSubsystem>())
			{
				Editors->OpenEditorForAsset(Asset);
			}
		}
		return FReply::Handled();
	}

	FReply HandleResyncClicked()
	{
		if (UFigmaBridgeSubsystem* Bridge = GetBridge())
		{
			Bridge->RequestFullSync();
		}
		return FReply::Handled();
	}

	TStrongObjectPtr<UFigmaBridgeView> View;
};

class FFigmaBridgeEditorModule : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		if (IsRunningCommandlet())
		{
			return;
		}
		FGlobalTabmanager::Get()->RegisterNomadTabSpawner(
				FigmaBridgeTabId,
				FOnSpawnTab::CreateLambda([](const FSpawnTabArgs&)
				{
					return SNew(SDockTab)
						.TabRole(ETabRole::NomadTab)
						[
							SNew(SFigmaBridgePanel)
						];
				}))
			.SetDisplayName(LOCTEXT("TabTitle", "FigmaBridge"))
			.SetTooltipText(LOCTEXT("TabTooltip", "Live view of the design sent by the FigmaBridge daemon."))
			.SetGroup(WorkspaceMenu::GetMenuStructure().GetToolsCategory());
	}

	virtual void ShutdownModule() override
	{
		if (FSlateApplication::IsInitialized())
		{
			FGlobalTabmanager::Get()->UnregisterNomadTabSpawner(FigmaBridgeTabId);
		}
	}
};

#undef LOCTEXT_NAMESPACE

IMPLEMENT_MODULE(FFigmaBridgeEditorModule, FigmaBridgeEditor)
