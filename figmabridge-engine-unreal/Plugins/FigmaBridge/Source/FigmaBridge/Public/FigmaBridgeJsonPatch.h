#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonValue.h"

/**
 * RFC 6902 JSON Patch over the engine's JSON DOM.
 *
 * Application is atomic and non-destructive: the input document is never
 * modified. Every operation produces a new tree that shares all untouched
 * subtrees with the previous one, so after a patch an unchanged node is
 * still the very same FJsonObject. The widget builder relies on that to
 * keep the widgets of unchanged nodes.
 */
class FIGMABRIDGE_API FFigmaBridgeJsonPatch
{
public:
	/**
	 * Applies Operations (an array of { op, path, from?, value? }) to Document.
	 * Returns false and sets OutError if any operation fails; OutDocument is
	 * only assigned on success.
	 */
	static bool Apply(
		const TSharedPtr<FJsonValue>& Document,
		const TArray<TSharedPtr<FJsonValue>>& Operations,
		TSharedPtr<FJsonValue>& OutDocument,
		FString& OutError);
};
