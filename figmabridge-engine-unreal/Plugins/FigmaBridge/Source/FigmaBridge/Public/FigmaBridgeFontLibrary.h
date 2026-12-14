#pragma once

#include "CoreMinimal.h"

/** A font file installed on this machine that matches a requested face. */
struct FFigmaBridgeFontFile
{
	FString Path;
	/** Index of the face inside a .ttc collection; 0 for single-face files. */
	int32 SubFaceIndex = 0;
	int32 Weight = 400;
	bool bItalic = false;
	/** For example "Regular", "SemiBold Italic". */
	FString StyleName;
};

/**
 * Finds the font files behind the font families a design uses.
 *
 * Figma does not give plugins the font files, so they are looked for in:
 *   1. the project's Fonts folder (<Project>/Fonts, any depth), matched by
 *      file name such as "Inter-SemiBold.ttf";
 *   2. the fonts installed in Windows.
 * Figma ships its own copies of Google fonts, so a font that looks fine in
 * Figma may be in neither place. Callers fall back to the engine's default
 * font when nothing is found.
 */
class FIGMABRIDGE_API FFigmaBridgeFontLibrary
{
public:
	/**
	 * The installed face of Family closest to Weight (100-900) and bItalic.
	 * Returns false if the family is not installed at all.
	 */
	static bool FindSystemFont(const FString& Family, int32 Weight, bool bItalic, FFigmaBridgeFontFile& OutFile);
};
