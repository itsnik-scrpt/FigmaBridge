#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"
#include "FigmaBridgeProcedural.h"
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

	/**
	 * Optional: a texture for generated pixels (gradients, shadows), or null.
	 * Without it gradients fall back to their first colour and shadows are left out.
	 */
	TFunction<UTexture2D*(const FFigmaBridgePixels& Pixels)> MakeTexture;

	/** A font object (UFont) for a face, or null to use the engine's default font. */
	TFunction<const UObject*(const FString& Family, int32 Weight, bool bItalic)> FindFont;

	/** Optional: an existing widget to use for this node instead of building one. */
	TFunction<UWidget*(const TSharedPtr<FJsonObject>& Node)> Reuse;

	/** Optional: called for every widget built for a node. */
	TFunction<void(const TSharedPtr<FJsonObject>& Node, UWidget* Widget)> Built;

	/**
	 * Optional, with bNameWidgets: the name for a widget built for a node.
	 * Role tells the widgets of one node apart: "" for its outer size box,
	 * "_Button", "_Fill", "_Text", "_Row", "_Column", "_Wrap", "_Canvas".
	 * Without it, names are made from the layer name.
	 */
	TFunction<FName(const TSharedPtr<FJsonObject>& Node, const FString& Role, UClass* Class)> NameFor;

	/**
	 * Optional: builds a component instance (an INSTANCE node below the root)
	 * as something else, such as a reusable widget. Return null to build it
	 * like any other node.
	 */
	TFunction<UWidget*(const TSharedPtr<FJsonObject>& Node)> BuildInstance;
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

	/** A layer name made into a valid widget name: letters, digits and underscores. */
	static FString SanitizeWidgetName(const FString& Name);

private:
	UWidget* BuildContainer(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout, UTexture2D* Picture, const FVector4& Inherited);
	UWidget* BuildText(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout);

	template <typename WidgetType>
	WidgetType* NewWidget(const TSharedPtr<FJsonObject>& Node = nullptr, const TCHAR* Suffix = TEXT(""));

	UObject* NewWidgetObject(UClass* Class, const TSharedPtr<FJsonObject>& Node, const TCHAR* Suffix);

	FFigmaBridgeBuildContext Context;

	/** Corner rounding a clipping parent hands to the child it is about to build. */
	FVector4 InheritedRadii = FVector4(0.0, 0.0, 0.0, 0.0);

	/** How deep the node being built is; the root is 1. */
	int32 Depth = 0;
};
