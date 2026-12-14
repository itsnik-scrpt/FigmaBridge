#include "FigmaBridgeUserWidget.h"

#include "FigmaBridgeModule.h"

#include "Blueprint/WidgetTree.h"
#include "Components/Button.h"
#include "Components/TextBlock.h"
#include "Components/WidgetSwitcher.h"
#include "Kismet/GameplayStatics.h"
#include "Kismet/KismetSystemLibrary.h"

void UFigmaBridgeUserWidget::NativePreConstruct()
{
	Super::NativePreConstruct();

	// Runs in the designer too, so each instance shows its own label there.
	for (const TPair<FName, FText>& Override : TextOverrides)
	{
		if (UTextBlock* Text = Cast<UTextBlock>(GetWidgetFromName(Override.Key)))
		{
			Text->SetText(Override.Value);
		}
	}
}

void UFigmaBridgeUserWidget::NativeConstruct()
{
	Super::NativeConstruct();

	if (UButton* Button = RootButtonName.IsNone() ? nullptr : Cast<UButton>(GetWidgetFromName(RootButtonName)))
	{
		Button->OnClicked.AddUniqueDynamic(this, &UFigmaBridgeUserWidget::HandleRootClicked);
		Button->OnPressed.AddUniqueDynamic(this, &UFigmaBridgeUserWidget::HandleRootPressed);
		Button->OnReleased.AddUniqueDynamic(this, &UFigmaBridgeUserWidget::HandleRootReleased);
		Button->OnHovered.AddUniqueDynamic(this, &UFigmaBridgeUserWidget::HandleRootHovered);
		Button->OnUnhovered.AddUniqueDynamic(this, &UFigmaBridgeUserWidget::HandleRootUnhovered);
	}
}

void UFigmaBridgeUserWidget::HandleRootClicked() { OnClicked.Broadcast(); }
void UFigmaBridgeUserWidget::HandleRootPressed() { OnPressed.Broadcast(); }
void UFigmaBridgeUserWidget::HandleRootReleased() { OnReleased.Broadcast(); }
void UFigmaBridgeUserWidget::HandleRootHovered() { OnHovered.Broadcast(); }
void UFigmaBridgeUserWidget::HandleRootUnhovered() { OnUnhovered.Broadcast(); }

UWidgetSwitcher* UFigmaBridgeUserWidget::FindSwitcher() const
{
	return ScreenSwitcherName.IsNone() ? nullptr : Cast<UWidgetSwitcher>(GetWidgetFromName(ScreenSwitcherName));
}

void UFigmaBridgeUserWidget::GoToScreen(FName ScreenName)
{
	UWidgetSwitcher* Switcher = FindSwitcher();
	UWidget* Screen = GetWidgetFromName(ScreenName);
	if (!Switcher || !Screen)
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("%s: no screen \"%s\" to go to. Sync the whole page in Figma so every screen is imported."),
			*GetName(), *ScreenName.ToString());
		return;
	}
	const int32 Target = Switcher->GetChildIndex(Screen);
	if (Target == INDEX_NONE || Target == Switcher->GetActiveWidgetIndex())
	{
		return;
	}
	ScreenHistory.Add(Switcher->GetActiveWidgetIndex());
	Switcher->SetActiveWidgetIndex(Target);
}

void UFigmaBridgeUserWidget::OpenOverlay(FName ScreenName)
{
	GoToScreen(ScreenName);
}

void UFigmaBridgeUserWidget::GoBack()
{
	UWidgetSwitcher* Switcher = FindSwitcher();
	if (Switcher && ScreenHistory.Num() > 0)
	{
		Switcher->SetActiveWidgetIndex(ScreenHistory.Pop());
	}
}

void UFigmaBridgeUserWidget::CloseOverlay()
{
	GoBack();
}

FName UFigmaBridgeUserWidget::GetCurrentScreen() const
{
	const UWidgetSwitcher* Switcher = FindSwitcher();
	const UWidget* Active = Switcher ? Switcher->GetActiveWidget() : nullptr;
	return Active ? Active->GetFName() : NAME_None;
}

void UFigmaBridgeUserWidget::SetLayerVisibility(FName LayerName, EFigmaBridgeVisibilityChange Change)
{
	UWidget* Layer = GetWidgetFromName(LayerName);
	if (!Layer)
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("%s: no layer \"%s\" to show or hide"), *GetName(), *LayerName.ToString());
		return;
	}
	const bool bVisible = Layer->GetVisibility() != ESlateVisibility::Collapsed && Layer->GetVisibility() != ESlateVisibility::Hidden;
	const bool bShow = Change == EFigmaBridgeVisibilityChange::Show || (Change == EFigmaBridgeVisibilityChange::Toggle && !bVisible);
	Layer->SetVisibility(bShow ? ESlateVisibility::SelfHitTestInvisible : ESlateVisibility::Collapsed);
	// A hidden button must stay clickable once shown again.
	if (bShow && Layer->IsA<UButton>())
	{
		Layer->SetVisibility(ESlateVisibility::Visible);
	}
}

void UFigmaBridgeUserWidget::OpenWebPage(const FString& Url)
{
	if (Url.StartsWith(TEXT("https://")) || Url.StartsWith(TEXT("http://")))
	{
		UKismetSystemLibrary::LaunchURL(Url);
	}
}

void UFigmaBridgeUserWidget::OpenLevelByName(FName LevelName)
{
	UGameplayStatics::OpenLevel(this, LevelName);
}

void UFigmaBridgeUserWidget::QuitTheGame()
{
	UKismetSystemLibrary::QuitGame(this, GetOwningPlayer(), EQuitPreference::Quit, false);
}

void UFigmaBridgeUserWidget::CallBlueprintEvent(FName EventName)
{
	UFunction* Function = FindFunction(EventName);
	if (!Function || Function->ParmsSize > 0)
	{
		UE_LOG(LogFigmaBridge, Warning, TEXT("%s: no Blueprint event \"%s\" without parameters"), *GetName(), *EventName.ToString());
		return;
	}
	ProcessEvent(Function, nullptr);
}
