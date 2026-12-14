#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"
#include "UObject/ObjectMacros.h"

class UTexture2D;
class UWidget;

/** Where a build puts its widgets and where it gets textures and fonts from. */
struct FIGMABRIDGE_API FFigmaBridgeBuildContext
{
	/** Outer of every widget created: a view for the live tree, a UWidgetTree for a Widget Blueprint. */
	UObject* Outer = nullptr;

	EObjectFlags Flags = RF_NoFlags;

	/** Name widgets after their design nodes (for a Widget Blueprint, where names are visible). */
	bool bNameWidgets = false;

	/** The texture for an image hash, or null if it is not available. */
	TFunction<UTexture2D*(const FString& Hash)> FindTexture;

	/** A font object (UFont) for a face, or null to use the engine's default font. */
	TFunction<const UObject*(const FString& Family, int32 Weight, bool bItalic)> FindFont;

	/** Optional: an existing widget to use for this node instead of building one. */
	TFunction<UWidget*(const TSharedPtr<FJsonObject>& Node)> Reuse;

	/** Optional: called for every widget built for a node. */
	TFunction<void(const TSharedPtr<FJsonObject>& Node, UWidget* Widget)> Built;
};

/**
 * Turns FigmaBridge IR nodes (see figmabridge-core/src/ir.ts) into UMG widgets.
 *
 * Auto-layout frames become horizontal / vertical / wrap boxes, frames
 * without auto-layout become canvas panels with absolutely placed children,
 * fixed sizes become size boxes, and fills, strokes and corner radii become
 * a border brush. Text becomes a text block; vector shapes and text with
 * emoji are drawn from the picture the plugin sends for them.
 */
class FIGMABRIDGE_API FFigmaBridgeWidgetBuilder
{
public:
	explicit FFigmaBridgeWidgetBuilder(FFigmaBridgeBuildContext InContext);

	/** Builds the widget for Node and everything below it. */
	UWidget* Build(const TSharedPtr<FJsonObject>& Node);

private:
	UWidget* BuildContainer(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout, UTexture2D* Picture, const FVector4& Inherited);
	UWidget* BuildText(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout);

	template <typename WidgetType>
	WidgetType* NewWidget(const TSharedPtr<FJsonObject>& Node = nullptr, const TCHAR* Suffix = TEXT(""));

	UObject* NewWidgetObject(UClass* Class, const TSharedPtr<FJsonObject>& Node, const TCHAR* Suffix);

	FFigmaBridgeBuildContext Context;

	/** Corner rounding a clipping parent hands to the child it is about to build. */
	FVector4 InheritedRadii = FVector4(0.0, 0.0, 0.0, 0.0);
};
