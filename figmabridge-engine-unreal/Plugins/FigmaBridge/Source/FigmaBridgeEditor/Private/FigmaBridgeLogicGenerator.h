#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

class UWidgetBlueprint;

/** One layer's logic graph and the widget it belongs to. */
struct FFigmaBridgeLogicSource
{
	/** The Figma layer's name, for the comment box around its nodes. */
	FString LayerName;
	/** The widget the events are bound to: a Button, or a FigmaBridge component widget. */
	FName WidgetName;
	/** The layer's IR logic graph ({ nodes, links }). */
	TSharedPtr<FJsonObject> Logic;
};

/**
 * Turns FigmaBridge logic graphs into real Blueprint nodes in a Widget
 * Blueprint:
 *
 * - Every "Call Blueprint Event" gets a Custom Event of that name in the
 *   Event Graph, if there is none yet. That is where your own logic goes;
 *   re-importing never touches it.
 * - Every graph becomes, in a graph page called "FigmaBridge Logic", an
 *   "On Clicked (<Button>)" style bound event wired to calls of the same
 *   actions (Go To Screen, Delay, Sequence, Open Level, your custom
 *   events, ...), laid out as in Figma and framed by a comment with the
 *   layer's name. That page is rebuilt on every import.
 *
 * Call after the widget tree is built and the Blueprint compiled once, so
 * the widgets exist as variables.
 */
class FFigmaBridgeLogicGenerator
{
public:
	/**
	 * ScreenNames and LayerNames map Figma node ids to widget names (screens
	 * in the switcher, and any layer). Returns the number of Blueprint nodes
	 * created; problems are added to OutWarnings.
	 */
	static int32 Generate(
		UWidgetBlueprint* Blueprint,
		const TArray<FFigmaBridgeLogicSource>& Sources,
		const TMap<FString, FName>& ScreenNames,
		const TMap<FString, FName>& LayerNames,
		TArray<FString>& OutWarnings);
};
