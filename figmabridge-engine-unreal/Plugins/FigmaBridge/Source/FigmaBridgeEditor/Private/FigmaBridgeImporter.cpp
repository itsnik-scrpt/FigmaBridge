#include "FigmaBridgeImporter.h"

#include "FigmaBridgeFontLibrary.h"
#include "FigmaBridgeSubsystem.h"
#include "FigmaBridgeWidgetBuilder.h"

#include "AssetRegistry/AssetRegistryModule.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetTree.h"
#include "Components/ScaleBox.h"
#include "Components/Widget.h"
#include "Engine/Font.h"
#include "Engine/FontFace.h"
#include "Engine/Texture2D.h"
#include "Factories/TextureFactory.h"
#include "FileHelpers.h"
#include "Fonts/CompositeFont.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/FeedbackContext.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "UObject/Package.h"
#include "WidgetBlueprint.h"
#include "WidgetBlueprintFactory.h"

namespace
{
	FString SanitizeAssetName(const FString& Name)
	{
		FString Result;
		for (const TCHAR Character : Name)
		{
			Result.AppendChar(FChar::IsAlnum(Character) && Character < 128 ? Character : TEXT('_'));
		}
		while (Result.ReplaceInline(TEXT("__"), TEXT("_")) > 0) {}
		Result.TrimCharInline(TEXT('_'), nullptr);
		return Result.IsEmpty() ? FString(TEXT("Design")) : Result.Left(48);
	}

	TSharedPtr<FJsonObject> Obj(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key)
	{
		const TSharedPtr<FJsonObject>* Found = nullptr;
		return Parent.IsValid() && Parent->TryGetObjectField(Key, Found) ? *Found : nullptr;
	}

	FString Str(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key)
	{
		FString Value;
		if (Parent.IsValid())
		{
			Parent->TryGetStringField(Key, Value);
		}
		return Value;
	}

	void ForEachObject(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key, TFunctionRef<void(const TSharedPtr<FJsonObject>&)> Visit)
	{
		const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
		if (Parent.IsValid() && Parent->TryGetArrayField(Key, Items))
		{
			for (const TSharedPtr<FJsonValue>& Item : *Items)
			{
				if (Item.IsValid() && Item->Type == EJson::Object)
				{
					Visit(Item->AsObject());
				}
			}
		}
	}

	struct FFontUse
	{
		FString Family;
		int32 Weight = 400;
		bool bItalic = false;
	};

	/** Collects every image hash (with the name of a node using it) and every font face in the tree. */
	void Scan(const TSharedPtr<FJsonObject>& Node, TMap<FString, FString>& OutImages, TArray<FFontUse>& OutFonts)
	{
		const FString Name = Str(Node, TEXT("name"));
		auto AddImage = [&](const FString& Hash)
		{
			if (!Hash.IsEmpty() && !OutImages.Contains(Hash))
			{
				OutImages.Add(Hash, Name);
			}
		};

		const TSharedPtr<FJsonObject> Style = Obj(Node, TEXT("style"));
		for (const TCHAR* Key : {TEXT("fills"), TEXT("strokes")})
		{
			ForEachObject(Style, Key, [&](const TSharedPtr<FJsonObject>& Paint)
			{
				if (Str(Paint, TEXT("type")) == TEXT("IMAGE"))
				{
					AddImage(Str(Paint, TEXT("imageHash")));
				}
			});
		}
		AddImage(Str(Obj(Node, TEXT("image")), TEXT("imageHash")));

		if (const TSharedPtr<FJsonObject> Text = Obj(Node, TEXT("text")))
		{
			FFontUse Use;
			Use.Family = Str(Text, TEXT("fontFamily"));
			double Weight = 400.0;
			Text->TryGetNumberField(TEXT("fontWeight"), Weight);
			Use.Weight = FMath::RoundToInt(Weight);
			Use.bItalic = Str(Text, TEXT("fontStyle")).Contains(TEXT("Italic"));
			OutFonts.Add(Use);
		}

		ForEachObject(Node, TEXT("children"), [&](const TSharedPtr<FJsonObject>& Child)
		{
			Scan(Child, OutImages, OutFonts);
		});
	}

	/** Loads the asset at PackageName if it exists; otherwise prepares an empty package for it. */
	template <typename AssetType>
	AssetType* FindOrPreparePackage(const FString& PackageName, UPackage*& OutPackage)
	{
		OutPackage = nullptr;
		AssetType* Existing = nullptr;
		if (FPackageName::DoesPackageExist(PackageName))
		{
			const FString ObjectPath = PackageName + TEXT(".") + FPackageName::GetLongPackageAssetName(PackageName);
			Existing = LoadObject<AssetType>(nullptr, *ObjectPath, nullptr, LOAD_NoWarn | LOAD_Quiet);
		}
		OutPackage = Existing ? Existing->GetOutermost() : CreatePackage(*PackageName);
		OutPackage->FullyLoad();
		return Existing;
	}

	void FinishAsset(UObject* Asset, bool bIsNew, TArray<UPackage*>& PackagesToSave)
	{
		if (bIsNew)
		{
			FAssetRegistryModule::AssetCreated(Asset);
		}
		Asset->MarkPackageDirty();
		PackagesToSave.AddUnique(Asset->GetOutermost());
	}

	UTexture2D* ImportTexture(const FString& PackageName, const TArray<uint8>& Bytes, TArray<UPackage*>& PackagesToSave)
	{
		UPackage* Package = nullptr;
		const bool bIsNew = FindOrPreparePackage<UTexture2D>(PackageName, Package) == nullptr;

		const bool bPng = Bytes.Num() > 4 && Bytes[0] == 0x89 && Bytes[1] == 0x50;
		UTextureFactory* Factory = NewObject<UTextureFactory>();
		Factory->AddToRoot();
		UTextureFactory::SuppressImportOverwriteDialog(true);
		const uint8* Start = Bytes.GetData();
		UTexture2D* Texture = Cast<UTexture2D>(Factory->FactoryCreateBinary(
			UTexture2D::StaticClass(), Package, FName(*FPackageName::GetLongPackageAssetName(PackageName)),
			RF_Public | RF_Standalone, nullptr, bPng ? TEXT("png") : TEXT("jpg"),
			Start, Start + Bytes.Num(), GWarn));
		Factory->RemoveFromRoot();
		if (!Texture)
		{
			return nullptr;
		}

		// UI texture: drawn 1:1 or scaled in 2D, never streamed, alpha kept.
		Texture->LODGroup = TEXTUREGROUP_UI;
		Texture->CompressionSettings = TC_EditorIcon; // "UserInterface2D (RGBA)"
		Texture->MipGenSettings = TMGS_NoMipmaps;
		Texture->SRGB = true;
		Texture->NeverStream = true;
		Texture->PostEditChange();

		FinishAsset(Texture, bIsNew, PackagesToSave);
		return Texture;
	}

	UFont* ImportFont(const FString& FontsFolder, const FString& Family, const FFigmaBridgeFontFile& File, TArray<UPackage*>& PackagesToSave)
	{
		const FString BaseName = SanitizeAssetName(Family + TEXT("_") + File.StyleName);

		UPackage* FontPackage = nullptr;
		const FString FontPackageName = FontsFolder / (TEXT("Font_") + BaseName);
		if (UFont* Existing = FindOrPreparePackage<UFont>(FontPackageName, FontPackage))
		{
			return Existing;
		}

		TArray<uint8> Data;
		if (!FFileHelper::LoadFileToArray(Data, *File.Path))
		{
			return nullptr;
		}

		// The font file itself, embedded in the project.
		UPackage* FacePackage = nullptr;
		const FString FacePackageName = FontsFolder / (TEXT("FF_") + BaseName);
		UFontFace* Face = FindOrPreparePackage<UFontFace>(FacePackageName, FacePackage);
		if (!Face)
		{
			Face = NewObject<UFontFace>(FacePackage, FName(*FPackageName::GetLongPackageAssetName(FacePackageName)), RF_Public | RF_Standalone);
			Face->SourceFilename = File.Path;
			Face->LoadingPolicy = EFontLoadingPolicy::Inline;
			Face->FontFaceData->SetData(MoveTemp(Data));
			Face->CacheSubFaces();
			FinishAsset(Face, true, PackagesToSave);
		}

		UFont* Font = NewObject<UFont>(FontPackage, FName(*FPackageName::GetLongPackageAssetName(FontPackageName)), RF_Public | RF_Standalone);
		Font->FontCacheType = EFontCacheType::Runtime;
		FTypefaceEntry& Entry = Font->CompositeFont.DefaultTypeface.Fonts.AddDefaulted_GetRef();
		Entry.Name = TEXT("Default");
		Entry.Font = FFontData(Face, File.SubFaceIndex);
		FinishAsset(Font, true, PackagesToSave);
		return Font;
	}
}

FString FFigmaBridgeImportResult::Describe() const
{
	if (!WidgetBlueprint)
	{
		return FString::Printf(TEXT("Import failed: %s"), *Error);
	}
	FString Text = FString::Printf(TEXT("Imported to %s: 1 Widget Blueprint, %d textures, %d fonts"), *Folder, Textures, Fonts);
	if (MissingTextures > 0)
	{
		Text += FString::Printf(TEXT("; %d images had not arrived yet"), MissingTextures);
	}
	if (MissingFonts.Num() > 0)
	{
		Text += FString::Printf(TEXT("; not installed, default font used: %s"), *FString::Join(MissingFonts, TEXT(", ")));
	}
	return Text;
}

FFigmaBridgeImportResult FFigmaBridgeImporter::Import(UFigmaBridgeSubsystem& Bridge)
{
	FFigmaBridgeImportResult Result;

	const TSharedPtr<FJsonObject> Document = Bridge.GetDocument();
	const TSharedPtr<FJsonObject> Root = Obj(Document, TEXT("root"));
	if (!Root.IsValid())
	{
		Result.Error = TEXT("there is no design to import yet");
		return Result;
	}

	const FString DesignName = SanitizeAssetName(Bridge.GetDocumentName());
	Result.Folder = FString(TEXT("/Game/FigmaBridge")) / DesignName;
	TArray<UPackage*> PackagesToSave;

	TMap<FString, FString> Images;
	TArray<FFontUse> FontUses;
	Scan(Root, Images, FontUses);

	// ---- Textures ----------------------------------------------------------
	TMap<FString, UTexture2D*> Textures;
	for (const TPair<FString, FString>& Image : Images)
	{
		const TArray<uint8>* Bytes = Bridge.FindAssetBytes(Image.Key);
		if (!Bytes)
		{
			++Result.MissingTextures;
			continue;
		}
		// The hash keeps names unique and stable when two nodes share a name.
		const FString AssetName = FString::Printf(TEXT("T_%s_%s"), *SanitizeAssetName(Image.Value), *Image.Key.Left(6));
		if (UTexture2D* Texture = ImportTexture(Result.Folder / TEXT("Textures") / AssetName, *Bytes, PackagesToSave))
		{
			Textures.Add(Image.Key, Texture);
			++Result.Textures;
		}
		else
		{
			++Result.MissingTextures;
		}
	}

	// ---- Fonts -------------------------------------------------------------
	TMap<FString, UFont*> FontsByFile;
	for (const FFontUse& Use : FontUses)
	{
		FFigmaBridgeFontFile File;
		if (!FFigmaBridgeFontLibrary::FindSystemFont(Use.Family, Use.Weight, Use.bItalic, File))
		{
			Result.MissingFonts.AddUnique(Use.Family);
			continue;
		}
		const FString Key = FString::Printf(TEXT("%s#%d"), *File.Path, File.SubFaceIndex);
		if (!FontsByFile.Contains(Key))
		{
			if (UFont* Font = ImportFont(Result.Folder / TEXT("Fonts"), Use.Family, File, PackagesToSave))
			{
				FontsByFile.Add(Key, Font);
				++Result.Fonts;
			}
		}
	}

	// ---- Widget Blueprint --------------------------------------------------
	const FString BlueprintPackageName = Result.Folder / (TEXT("WBP_") + DesignName);
	UPackage* BlueprintPackage = nullptr;
	UWidgetBlueprint* Blueprint = FindOrPreparePackage<UWidgetBlueprint>(BlueprintPackageName, BlueprintPackage);
	const bool bNewBlueprint = Blueprint == nullptr;
	if (bNewBlueprint)
	{
		UWidgetBlueprintFactory* Factory = NewObject<UWidgetBlueprintFactory>();
		Factory->ParentClass = UUserWidget::StaticClass();
		Blueprint = Cast<UWidgetBlueprint>(Factory->FactoryCreateNew(
			UWidgetBlueprint::StaticClass(), BlueprintPackage, FName(*FPackageName::GetLongPackageAssetName(BlueprintPackageName)),
			RF_Public | RF_Standalone, nullptr, GWarn));
	}
	if (!Blueprint || !Blueprint->WidgetTree)
	{
		Result.Error = TEXT("the Widget Blueprint could not be created");
		return Result;
	}

	// Start from an empty tree; old widgets are moved aside so their names are free again.
	Blueprint->Modify();
	TArray<UWidget*> OldWidgets;
	Blueprint->WidgetTree->GetAllWidgets(OldWidgets);
	Blueprint->WidgetTree->RootWidget = nullptr;
	for (UWidget* Old : OldWidgets)
	{
		Old->Rename(nullptr, GetTransientPackage(), REN_DontCreateRedirectors | REN_NonTransactional);
	}

	FFigmaBridgeBuildContext Context;
	Context.Outer = Blueprint->WidgetTree;
	Context.Flags = RF_Transactional;
	Context.bNameWidgets = true;
	Context.FindTexture = [&Textures](const FString& Hash) -> UTexture2D*
	{
		UTexture2D* const* Found = Textures.Find(Hash);
		return Found ? *Found : nullptr;
	};
	Context.FindFont = [&FontsByFile](const FString& Family, int32 Weight, bool bItalic) -> const UObject*
	{
		FFigmaBridgeFontFile File;
		if (!FFigmaBridgeFontLibrary::FindSystemFont(Family, Weight, bItalic, File))
		{
			return nullptr;
		}
		UFont* const* Found = FontsByFile.Find(FString::Printf(TEXT("%s#%d"), *File.Path, File.SubFaceIndex));
		return Found ? *Found : nullptr;
	};

	UWidget* Design = FFigmaBridgeWidgetBuilder(MoveTemp(Context)).Build(Root);

	// The design keeps its own proportions and is scaled to whatever screen
	// it is shown on: a 1920x1080 frame fills a 1080p screen exactly, and
	// smaller or larger frames grow or shrink to fit, centred.
	UScaleBox* FitToScreen = Blueprint->WidgetTree->ConstructWidget<UScaleBox>(UScaleBox::StaticClass(), TEXT("FitToScreen"));
	FitToScreen->SetStretch(EStretch::ScaleToFit);
	FitToScreen->SetStretchDirection(EStretchDirection::Both);
	FitToScreen->SetContent(Design);
	Blueprint->WidgetTree->RootWidget = FitToScreen;

	FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(Blueprint);
	FKismetEditorUtilities::CompileBlueprint(Blueprint);

	// Preview the widget in the designer at 1080p.
	if (Blueprint->GeneratedClass)
	{
		if (UUserWidget* Defaults = Blueprint->GeneratedClass->GetDefaultObject<UUserWidget>())
		{
			Defaults->DesignSizeMode = EDesignPreviewSizeMode::Custom;
			Defaults->DesignTimeSize = FVector2D(1920.0, 1080.0);
		}
	}
	FinishAsset(Blueprint, bNewBlueprint, PackagesToSave);

	UEditorLoadingAndSavingUtils::SavePackages(PackagesToSave, /*bOnlyDirty*/ false);

	Result.WidgetBlueprint = Blueprint;
	return Result;
}
