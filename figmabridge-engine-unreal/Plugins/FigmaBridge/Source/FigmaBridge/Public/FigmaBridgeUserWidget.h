#pragma once

#include "CoreMinimal.h"
#include "Blueprint/UserWidget.h"
#include "FigmaBridgeUserWidget.generated.h"

class UButton;
class UWidgetSwitcher;

UENUM(BlueprintType)
enum class EFigmaBridgeVisibilityChange : uint8
{
	Show,
	Hide,
	Toggle
};

DECLARE_DYNAMIC_MULTICAST_DELEGATE(FOnFigmaBridgeButtonEvent);

/**
 * Parent class of every Widget Blueprint FigmaBridge imports.
 *
 * - The functions here are what the generated "FigmaBridge Logic" graph
 *   calls: go to a screen, go back, show or hide a layer, open a level, quit.
 *   They are ordinary Blueprint functions, so they can be used by hand too.
 * - A component widget whose root is a button re-broadcasts that button's
 *   events (On Clicked, On Hovered, ...), so a screen can bind to them on
 *   each instance.
 * - Text Overrides set the label of named Text Blocks, which is how each
 *   instance of a component shows its own text.
 */
UCLASS(Abstract)
class FIGMABRIDGE_API UFigmaBridgeUserWidget : public UUserWidget
{
	GENERATED_BODY()

public:
	/** Shows the screen (a child of the screen switcher) with this name, remembering where you came from. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Screens")
	void GoToScreen(FName ScreenName);

	/** Like Go To Screen. Overlays are shown as screens for now. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Screens")
	void OpenOverlay(FName ScreenName);

	/** Returns to the previous screen. Does nothing on the first one. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Screens")
	void GoBack();

	/** Same as Go Back. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Screens")
	void CloseOverlay();

	/** Shows, hides or toggles the widget with this name. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Layers")
	void SetLayerVisibility(FName LayerName, EFigmaBridgeVisibilityChange Change);

	/** Opens a web page in the default browser. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Game")
	void OpenWebPage(const FString& Url);

	/** Loads a level by name. */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Game")
	void OpenLevelByName(FName LevelName);

	/** Quits the game (or ends Play In Editor). */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Game")
	void QuitTheGame();

	/**
	 * Runs the Blueprint custom event (or function without parameters) with
	 * this name on this widget. Used when a generated call cannot reference
	 * the event directly.
	 */
	UFUNCTION(BlueprintCallable, Category = "FigmaBridge|Game")
	void CallBlueprintEvent(FName EventName);

	/** The name of the screen currently shown, or None. */
	UFUNCTION(BlueprintPure, Category = "FigmaBridge|Screens")
	FName GetCurrentScreen() const;

	/** Text Block name -> text it shows, applied when the widget is constructed. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "FigmaBridge")
	TMap<FName, FText> TextOverrides;

	/** Fired when this widget's root button is clicked (component widgets). */
	UPROPERTY(BlueprintAssignable, Category = "FigmaBridge|Events")
	FOnFigmaBridgeButtonEvent OnClicked;

	UPROPERTY(BlueprintAssignable, Category = "FigmaBridge|Events")
	FOnFigmaBridgeButtonEvent OnPressed;

	UPROPERTY(BlueprintAssignable, Category = "FigmaBridge|Events")
	FOnFigmaBridgeButtonEvent OnReleased;

	UPROPERTY(BlueprintAssignable, Category = "FigmaBridge|Events")
	FOnFigmaBridgeButtonEvent OnHovered;

	UPROPERTY(BlueprintAssignable, Category = "FigmaBridge|Events")
	FOnFigmaBridgeButtonEvent OnUnhovered;

	/** Name of the Widget Switcher holding the screens; None when there is only one screen. Set by the importer. */
	UPROPERTY(VisibleAnywhere, Category = "FigmaBridge|Import")
	FName ScreenSwitcherName;

	/** Name of the button whose events this widget re-broadcasts; None when it has none. Set by the importer. */
	UPROPERTY(VisibleAnywhere, Category = "FigmaBridge|Import")
	FName RootButtonName;

#if WITH_EDITORONLY_DATA
	/**
	 * "<Figma layer id>|<role>" -> widget name, so a re-import gives each
	 * layer's widget the same name even when the layer was renamed, and
	 * Blueprint logic bound to it keeps working. Maintained by the importer.
	 */
	UPROPERTY()
	TMap<FString, FName> FigmaWidgetNames;
#endif

protected:
	virtual void NativePreConstruct() override;
	virtual void NativeConstruct() override;

private:
	UWidgetSwitcher* FindSwitcher() const;

	UFUNCTION()
	void HandleRootClicked();
	UFUNCTION()
	void HandleRootPressed();
	UFUNCTION()
	void HandleRootReleased();
	UFUNCTION()
	void HandleRootHovered();
	UFUNCTION()
	void HandleRootUnhovered();

	/** Screens visited before the current one, most recent last. */
	TArray<int32> ScreenHistory;
};
