#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

/** Pixels of a generated picture, sRGB, row by row from the top. */
struct FIGMABRIDGE_API FFigmaBridgePixels
{
	int32 Width = 0;
	int32 Height = 0;
	TArray<FColor> Pixels;
	/** Stable identity of what was drawn, for caching and asset names. */
	FString Key;
};

/**
 * Pictures Slate cannot draw itself, generated on the CPU: gradient fills
 * and blurred drop shadows. They are small (at most 256 pixels a side) and
 * stretched to size; gradients and blurs stay smooth when stretched.
 */
class FIGMABRIDGE_API FFigmaBridgeProcedural
{
public:
	/** Longest side of a generated picture. */
	static constexpr int32 MaxSide = 256;

	/**
	 * A GRADIENT_LINEAR or GRADIENT_RADIAL paint (IR) over a node of Size,
	 * evaluated exactly as Figma's gradient transform places it. Paint
	 * opacity is baked in. Returns false for other paints.
	 */
	static bool RenderGradient(const TSharedPtr<FJsonObject>& Paint, FVector2D Size, FFigmaBridgePixels& Out);

	/**
	 * A drop shadow of a node of Size with these corner radii: the node's
	 * rounded box grown by Spread and blurred by Radius (Figma's blur
	 * radius), in Color. The picture covers the node plus OutMargin on every
	 * side, so it must be drawn that much larger than the node, centred,
	 * then moved by the shadow's offset.
	 */
	static void RenderShadow(FVector2D Size, const FVector4& Radii, float Radius, float Spread, const FColor& Color,
		FFigmaBridgePixels& Out, float& OutMargin);
};
