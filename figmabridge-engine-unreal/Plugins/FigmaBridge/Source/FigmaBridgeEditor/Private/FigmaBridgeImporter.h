#pragma once

#include "CoreMinimal.h"

class UFigmaBridgeSubsystem;
class UWidgetBlueprint;

/** What an import created or updated. */
struct FFigmaBridgeImportResult
{
	/** The Widget Blueprint holding the design; null if the import failed. */
	UWidgetBlueprint* WidgetBlueprint = nullptr;
	/** Content folder everything was saved under, e.g. /Game/FigmaBridge/Main_Menu. */
	FString Folder;
	int32 Textures = 0;
	int32 MissingTextures = 0;
	int32 Fonts = 0;
	/** Font families the design uses that are not installed on this machine. */
	TArray<FString> MissingFonts;
	FString Error;

	FString Describe() const;
};

/**
 * Saves the design the subsystem currently holds into the project:
 *
 *   /Game/FigmaBridge/<Design>/Textures/T_*   one texture per image, icon and
 *                                             emoji picture, set up for UI
 *                                             (UI group, no mips, uncompressed,
 *                                             alpha kept)
 *   /Game/FigmaBridge/<Design>/Fonts/         a Font Face and a Font for every
 *                                             installed face the design uses
 *   /Game/FigmaBridge/<Design>/WBP_<Design>   a Widget Blueprint laid out like
 *                                             the design, using those assets
 *
 * Importing again updates the same assets in place.
 */
class FFigmaBridgeImporter
{
public:
	static FFigmaBridgeImportResult Import(UFigmaBridgeSubsystem& Bridge);
};
