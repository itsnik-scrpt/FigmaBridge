#pragma once

#include "CoreMinimal.h"
#include "Components/Widget.h"
#include "Dom/JsonObject.h"
#include "UObject/Object.h"
#include "FigmaBridgeView.generated.h"

class SWidget;
class UBorder;
class UFigmaBridgeSubsystem;

/**
 * Builds the current FigmaBridge document as a tree of UMG widgets and keeps
 * it up to date.
 *
 * Mapping: auto-layout frames become horizontal / vertical / wrap boxes,
 * frames without auto-layout become canvas panels with absolutely placed
 * children, fixed sizes become size boxes, fills, strokes and corner radii
 * become a rounded-box border brush, text becomes a text block.
 *
 * Updates are incremental. A patched document shares every untouched node
 * object with the previous one (see FFigmaBridgeJsonPatch), so the widget of
 * a node whose subtree did not change is kept as it is and only re-attached.
 */
UCLASS()
class FIGMABRIDGE_API UFigmaBridgeView : public UObject
{
	GENERATED_BODY()

public:
	virtual void BeginDestroy() override;

	/** The Slate widget showing the design. Starts following the subsystem's document. */
	TSharedRef<SWidget> TakeWidget();

	/** Releases the Slate widgets; call when the hosting Slate widget goes away. */
	void ReleaseSlate();

	/** Rebuilds from the subsystem's current document. */
	void Refresh();

	/** Widgets created by the last refresh. */
	int32 GetBuiltCount() const { return BuiltCount; }

	/** Widgets kept from before by the last refresh. */
	int32 GetReusedCount() const { return ReusedCount; }

private:
	struct FCacheEntry
	{
		/** Keeps the node alive so its address cannot be reused by another node. */
		TSharedPtr<FJsonObject> Node;
		TWeakObjectPtr<UWidget> Widget;
	};

	void EnsureHost();
	UWidget* BuildNode(const TSharedPtr<FJsonObject>& Node);
	UWidget* BuildContainer(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout);
	UWidget* BuildText(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout);
	void KeepSubtree(const TSharedPtr<FJsonObject>& Node);

	template <typename WidgetType>
	WidgetType* NewWidget()
	{
		return NewObject<WidgetType>(this);
	}

	UPROPERTY(Transient)
	TObjectPtr<UBorder> Host;

	TWeakObjectPtr<UFigmaBridgeSubsystem> Subsystem;
	FDelegateHandle DocumentChangedHandle;

	TMap<const FJsonObject*, FCacheEntry> Cache;
	TMap<const FJsonObject*, FCacheEntry> NextCache;
	int32 CachedAssetRevision = -1;
	int32 BuiltCount = 0;
	int32 ReusedCount = 0;
};

/**
 * A UMG widget that shows the live FigmaBridge design. Add it to any Widget
 * Blueprint from the palette (FigmaBridge category), then connect with the
 * FigmaBridge subsystem's "Connect To Local Daemon".
 */
UCLASS(meta = (DisplayName = "FigmaBridge Design"))
class FIGMABRIDGE_API UFigmaBridgeWidget : public UWidget
{
	GENERATED_BODY()

public:
	virtual void ReleaseSlateResources(bool bReleaseChildren) override;

#if WITH_EDITOR
	virtual const FText GetPaletteCategory() override;
#endif

protected:
	virtual TSharedRef<SWidget> RebuildWidget() override;

private:
	UPROPERTY(Transient)
	TObjectPtr<UFigmaBridgeView> View;
};
