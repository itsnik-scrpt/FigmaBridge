#pragma once

#include "CoreMinimal.h"
#include "Engine/DeveloperSettings.h"
#include "FigmaBridgeSettings.generated.h"

/** Project Settings > Plugins > FigmaBridge. */
UCLASS(config = EditorPerProjectUserSettings, meta = (DisplayName = "FigmaBridge"))
class UFigmaBridgeSettings : public UDeveloperSettings
{
	GENERATED_BODY()

public:
	virtual FName GetCategoryName() const override { return TEXT("Plugins"); }

	/**
	 * When a font the design uses is neither in the project's Fonts folder
	 * nor installed, download it from Google Fonts (fonts.googleapis.com)
	 * into the Fonts folder during import. Only the font family names are
	 * sent. Most Figma fonts are Google Fonts; others still need to be added
	 * by hand.
	 */
	UPROPERTY(config, EditAnywhere, Category = "Fonts", meta = (DisplayName = "Download missing Google Fonts"))
	bool bDownloadMissingFonts = false;
};
