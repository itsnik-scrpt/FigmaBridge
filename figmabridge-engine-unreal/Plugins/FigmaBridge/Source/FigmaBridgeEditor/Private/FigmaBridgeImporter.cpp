#include "FigmaBridgeImporter.h"

#include "FigmaBridgeFontLibrary.h"
#include "FigmaBridgeLogicGenerator.h"
#include "FigmaBridgeSubsystem.h"
#include "FigmaBridgeUserWidget.h"
#include "FigmaBridgeWidgetBuilder.h"

#include "FigmaBridgeSettings.h"

#include "Components/WidgetSwitcher.h"
#include "GenericPlatform/GenericPlatformHttp.h"
#include "HttpManager.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Misc/Paths.h"
#include "Misc/SecureHash.h"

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

namespace
{
	/**
	 * Waits for an HTTP request in the editor or a commandlet, where nothing
	 * else ticks the HTTP manager. Returns the body when the server answered 200.
	 */
	bool FetchBlocking(const FString& Url, TArray<uint8>& OutBody, double TimeoutSeconds = 20.0)
	{
		const TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Request = FHttpModule::Get().CreateRequest();
		Request->SetURL(Url);
		Request->SetVerb(TEXT("GET"));
		// An agent Google Fonts does not recognise as a browser gets TrueType files, which Unreal reads.
		Request->SetHeader(TEXT("User-Agent"), TEXT("FigmaBridge"));
		Request->ProcessRequest();
		const double Deadline = FPlatformTime::Seconds() + TimeoutSeconds;
		while (!EHttpRequestStatus::IsFinished(Request->GetStatus()) && FPlatformTime::Seconds() < Deadline)
		{
			FHttpModule::Get().GetHttpManager().Tick(0.05f);
			FPlatformProcess::Sleep(0.05f);
		}
		const FHttpResponsePtr Response = Request->GetResponse();
		if (!Response.IsValid() || Response->GetResponseCode() != 200)
		{
			Request->CancelRequest();
			return false;
		}
		OutBody = Response->GetContent();
		return true;
	}

	/** Style words a font file name uses for a weight, e.g. 600 -> "SemiBold". */
	FString WeightWord(int32 Weight)
	{
		static const TCHAR* Words[] = { TEXT("Thin"), TEXT("ExtraLight"), TEXT("Light"), TEXT("Regular"), TEXT("Medium"),
			TEXT("SemiBold"), TEXT("Bold"), TEXT("ExtraBold"), TEXT("Black") };
		return Words[FMath::Clamp((Weight + 50) / 100, 1, 9) - 1];
	}

	/**
	 * Downloads one face of a Google Fonts family into the project's Fonts
	 * folder, named so the font library finds it ("Inter-SemiBoldItalic.ttf").
	 */
	bool DownloadGoogleFont(const FString& Family, int32 Weight, bool bItalic, FFigmaBridgeImportResult& Result)
	{
		const int32 Snapped = FMath::Clamp(FMath::RoundToInt(Weight / 100.0) * 100, 100, 900);
		const FString Query = FString::Printf(TEXT("https://fonts.googleapis.com/css2?family=%s:ital,wght@%d,%d"),
			*FGenericPlatformHttp::UrlEncode(Family).Replace(TEXT("%20"), TEXT("+")), bItalic ? 1 : 0, Snapped);
		TArray<uint8> Css;
		if (!FetchBlocking(Query, Css))
		{
			Result.Warnings.Add(FString::Printf(TEXT("%s %d%s is not on Google Fonts (or Google Fonts could not be reached)"),
				*Family, Snapped, bItalic ? TEXT(" italic") : TEXT("")));
			return false;
		}
		const FString Text = FString(UTF8_TO_TCHAR(reinterpret_cast<const ANSICHAR*>(Css.GetData()))).Left(Css.Num());
		const int32 Start = Text.Find(TEXT("url("));
		const int32 End = Start == INDEX_NONE ? INDEX_NONE : Text.Find(TEXT(")"), ESearchCase::CaseSensitive, ESearchDir::FromStart, Start);
		const FString FontUrl = Start == INDEX_NONE || End == INDEX_NONE ? FString() : Text.Mid(Start + 4, End - Start - 4).TrimQuotes();
		if (!FontUrl.StartsWith(TEXT("https://fonts.gstatic.com/")))
		{
			Result.Warnings.Add(FString::Printf(TEXT("Google Fonts sent no font file for %s"), *Family));
			return false;
		}
		TArray<uint8> FontData;
		if (!FetchBlocking(FontUrl, FontData) || FontData.Num() < 4)
		{
			Result.Warnings.Add(FString::Printf(TEXT("could not download %s"), *Family));
			return false;
		}
		// Only TrueType or OpenType data is kept.
		const bool bTrueType = FontData[0] == 0x00 && FontData[1] == 0x01 && FontData[2] == 0x00 && FontData[3] == 0x00;
		const bool bOpenType = FontData[0] == 'O' && FontData[1] == 'T' && FontData[2] == 'T' && FontData[3] == 'O';
		if (!bTrueType && !bOpenType)
		{
			Result.Warnings.Add(FString::Printf(TEXT("Google Fonts sent %s in a format Unreal cannot read"), *Family));
			return false;
		}
		FString Style = WeightWord(Snapped);
		if (bItalic)
		{
			Style = Style == TEXT("Regular") ? FString(TEXT("Italic")) : Style + TEXT("Italic");
		}
		const FString FileName = FFigmaBridgeWidgetBuilder::SanitizeWidgetName(Family).Replace(TEXT("_"), TEXT("")) + TEXT("-") + Style + (bTrueType ? TEXT(".ttf") : TEXT(".otf"));
		const FString Path = FPaths::ProjectDir() / TEXT("Fonts") / FileName;
		if (!FFileHelper::SaveArrayToFile(FontData, *Path))
		{
			return false;
		}
		++Result.DownloadedFonts;
		return true;
	}

	/** Shape of a subtree (types and child counts), to tell whether an instance matches its component's widget. */
	FString Signature(const TSharedPtr<FJsonObject>& Node)
	{
		FString Result = Str(Node, TEXT("type"));
		Result += TEXT("(");
		ForEachObject(Node, TEXT("children"), [&](const TSharedPtr<FJsonObject>& Child)
		{
			Result += Signature(Child);
		});
		return Result + TEXT(")");
	}

	/** Every text node below Node (Node included), by its child-index path. */
	void CollectTexts(const TSharedPtr<FJsonObject>& Node, const FString& Path, TMap<FString, TSharedPtr<FJsonObject>>& Out)
	{
		if (Obj(Node, TEXT("text")).IsValid())
		{
			Out.Add(Path, Node);
		}
		int32 Index = 0;
		ForEachObject(Node, TEXT("children"), [&](const TSharedPtr<FJsonObject>& Child)
		{
			CollectTexts(Child, Path + TEXT("/") + FString::FromInt(Index++), Out);
		});
	}

	/** The text a text node shows, with its letter case applied. */
	FString ShownText(const TSharedPtr<FJsonObject>& Node)
	{
		const TSharedPtr<FJsonObject> Text = Obj(Node, TEXT("text"));
		FString Characters = Str(Text, TEXT("characters"));
		const FString Case = Str(Text, TEXT("textCase"));
		return Case == TEXT("UPPER") ? Characters.ToUpper() : Case == TEXT("LOWER") ? Characters.ToLower() : Characters;
	}

	/** Every destination id that a logic graph or click list below Node points at. */
	void CollectDestinations(const TSharedPtr<FJsonObject>& Node, TSet<FString>& Out)
	{
		ForEachObject(Obj(Node, TEXT("logic")), TEXT("nodes"), [&](const TSharedPtr<FJsonObject>& LogicNode)
		{
			const FString Destination = Str(Obj(LogicNode, TEXT("action")), TEXT("destinationId"));
			if (!Destination.IsEmpty())
			{
				Out.Add(Destination);
			}
		});
		ForEachObject(Node, TEXT("children"), [&](const TSharedPtr<FJsonObject>& Child)
		{
			CollectDestinations(Child, Out);
		});
	}

	struct FComponentWidget
	{
		UWidgetBlueprint* Blueprint = nullptr;
		FString Signature;
		/** Child-index path -> text node, in the node the widget was built from. */
		TMap<FString, TSharedPtr<FJsonObject>> SourceTexts;
		/** Child-index path -> name of its Text Block in the component widget. */
		TMap<FString, FName> TextNames;
	};

	/** State shared by the Widget Blueprints of one import: the screen and its components. */
	class FImportSession
	{
	public:
		FImportSession(FFigmaBridgeImportResult& InResult, TArray<UPackage*>& InPackages,
			const TMap<FString, UTexture2D*>& InTextures, const TMap<FString, UFont*>& InFonts)
			: Result(InResult), Packages(InPackages), Textures(InTextures), FontsByFile(InFonts)
		{
		}

		/** Loads the Widget Blueprint at PackageName, or creates it; either way its parent is the FigmaBridge widget class. */
		UWidgetBlueprint* LoadOrCreateBlueprint(const FString& PackageName, bool& bOutNew)
		{
			UPackage* Package = nullptr;
			UWidgetBlueprint* Blueprint = FindOrPreparePackage<UWidgetBlueprint>(PackageName, Package);
			bOutNew = Blueprint == nullptr;
			if (bOutNew)
			{
				UWidgetBlueprintFactory* Factory = NewObject<UWidgetBlueprintFactory>();
				Factory->ParentClass = UFigmaBridgeUserWidget::StaticClass();
				Blueprint = Cast<UWidgetBlueprint>(Factory->FactoryCreateNew(
					UWidgetBlueprint::StaticClass(), Package, FName(*FPackageName::GetLongPackageAssetName(PackageName)),
					RF_Public | RF_Standalone, nullptr, GWarn));
			}
			else if (Blueprint->ParentClass != UFigmaBridgeUserWidget::StaticClass() && !Blueprint->ParentClass->IsChildOf(UFigmaBridgeUserWidget::StaticClass()))
			{
				// Imported before FigmaBridge had its own widget class.
				Blueprint->ParentClass = UFigmaBridgeUserWidget::StaticClass();
			}
			return Blueprint && Blueprint->WidgetTree ? Blueprint : nullptr;
		}

		/**
		 * Builds Root into the Blueprint's widget tree, replacing what was
		 * there, compiles it, and generates its logic. bTopLevel: the design
		 * fits the screen, and top-level frames that buttons navigate between
		 * become screens of a Widget Switcher.
		 */
		void BuildBlueprint(UWidgetBlueprint* Blueprint, const TSharedPtr<FJsonObject>& Root, bool bTopLevel)
		{
			UWidgetTree* Tree = Blueprint->WidgetTree;
			UFigmaBridgeUserWidget* OldDefaults = Blueprint->GeneratedClass ? Cast<UFigmaBridgeUserWidget>(Blueprint->GeneratedClass->GetDefaultObject(false)) : nullptr;
			const TMap<FString, FName> OldNames = OldDefaults ? OldDefaults->FigmaWidgetNames : TMap<FString, FName>();

			// Components first (see PrepareComponents).
			PrepareComponents(Root);

			// Start from an empty tree; old widgets are moved aside so their names are free again.
			Blueprint->Modify();
			TArray<UWidget*> OldWidgets;
			Tree->GetAllWidgets(OldWidgets);
			Tree->RootWidget = nullptr;
			for (UWidget* Old : OldWidgets)
			{
				Old->Rename(nullptr, GetTransientPackage(), REN_DontCreateRedirectors | REN_NonTransactional);
			}

			TMap<FString, FName> NewNames;
			TMap<FString, FName> LayerNames;
			TMap<FString, FName> ClickNames;
			TSet<FName> Variables;
			TMap<const FJsonObject*, FString> TextPaths;
			TMap<FString, FName> TextNames;
			TArray<TSharedPtr<FJsonObject>> LogicNodes;
			if (!bTopLevel)
			{
				TMap<FString, TSharedPtr<FJsonObject>> Texts;
				CollectTexts(Root, TEXT(""), Texts);
				for (const TPair<FString, TSharedPtr<FJsonObject>>& Text : Texts)
				{
					TextPaths.Add(Text.Value.Get(), Text.Key);
				}
			}

			// The plain name when it is free ("Score"), numbered only on a clash ("Score_1").
			TSet<FName> Taken;
			auto UniqueName = [&](const FString& Base, UClass* Class) -> FName
			{
				FName Name(*Base);
				for (int32 Number = 1; Taken.Contains(Name) || FindObjectFast<UObject>(Tree, Name); ++Number)
				{
					Name = FName(*FString::Printf(TEXT("%s_%d"), *Base, Number));
				}
				Taken.Add(Name);
				return Name;
			};

			FFigmaBridgeBuildContext Context;
			Context.Outer = Tree;
			Context.Flags = RF_Transactional;
			Context.bNameWidgets = true;
			Context.FindTexture = [this](const FString& Hash) -> UTexture2D*
			{
				UTexture2D* const* Found = Textures.Find(Hash);
				return Found ? *Found : nullptr;
			};
			Context.MakeTexture = [this](const FFigmaBridgePixels& Pixels) -> UTexture2D*
			{
				return GeneratedTexture(Pixels);
			};
			Context.FindFont = [this](const FString& Family, int32 Weight, bool bItalic) -> const UObject*
			{
				FFigmaBridgeFontFile File;
				if (!FFigmaBridgeFontLibrary::FindSystemFont(Family, Weight, bItalic, File))
				{
					return nullptr;
				}
				UFont* const* Found = FontsByFile.Find(FString::Printf(TEXT("%s#%d"), *File.Path, File.SubFaceIndex));
				return Found ? *Found : nullptr;
			};
			// Each layer's widgets keep the names they got the first time, so
			// renaming a layer in Figma does not break Blueprint logic bound to it.
			TFunction<FName(const TSharedPtr<FJsonObject>&, const FString&, UClass*)> NameFor = [&](const TSharedPtr<FJsonObject>& Node, const FString& Role, UClass* Class) -> FName
			{
				const FString Id = Str(Node, TEXT("id"));
				const FString Key = Id + TEXT("|") + Role;
				const FString LayerName = Str(Node, TEXT("name"));
				const bool bScriptText = Role == TEXT("_Text") && LayerName.StartsWith(TEXT("$"));

				FName Name;
				const FName* Previous = OldNames.Find(Key);
				if (Previous && !Taken.Contains(*Previous) && !FindObjectFast<UObject>(Tree, *Previous))
				{
					Name = *Previous;
					Taken.Add(Name);
				}
				else
				{
					FString Base = FFigmaBridgeWidgetBuilder::SanitizeWidgetName(LayerName) + Role;
					if (LayerName.StartsWith(TEXT("$")))
					{
						// "$Price" texts are meant for code: their Text Block is called
						// just "Price", and the box around it "Price_Box".
						const FString Clean = FFigmaBridgeWidgetBuilder::SanitizeWidgetName(LayerName.RightChop(1));
						Base = bScriptText ? Clean : Clean + (Role.IsEmpty() ? FString(TEXT("_Box")) : Role);
					}
					else if (Role.IsEmpty() && Str(Node, TEXT("type")) == TEXT("INSTANCE"))
					{
						// Instances usually share their component's name ("Button"):
						// name them after their label instead ("Play_Button").
						TMap<FString, TSharedPtr<FJsonObject>> Labels;
						CollectTexts(Node, TEXT(""), Labels);
						if (Labels.Num() == 1)
						{
							const FString Label = FFigmaBridgeWidgetBuilder::SanitizeWidgetName(ShownText(Labels.CreateConstIterator()->Value));
							if (!Label.StartsWith(TEXT("Node_")))
							{
								Base = Label + TEXT("_") + FFigmaBridgeWidgetBuilder::SanitizeWidgetName(LayerName);
							}
						}
					}
					Name = UniqueName(Base, Class);
				}
				NewNames.Add(Key, Name);
				if (Role.IsEmpty())
				{
					LayerNames.Add(Id, Name);
				}
				else if (Role == TEXT("_Button"))
				{
					ClickNames.Add(Id, Name);
					Variables.Add(Name);
				}
				else if (Role == TEXT("_Text"))
				{
					if (bScriptText)
					{
						Variables.Add(Name);
					}
					if (const FString* Path = TextPaths.Find(Node.Get()))
					{
						TextNames.Add(*Path, Name);
					}
				}
				return Name;
			};
			Context.NameFor = NameFor;
			Context.BuildInstance = [&](const TSharedPtr<FJsonObject>& Node) -> UWidget*
			{
				UFigmaBridgeUserWidget* Instance = BuildComponentInstance(Tree, Node, [&](UClass* Class)
				{
					return NameFor(Node, TEXT(""), Class);
				});
				if (Instance)
				{
					ClickNames.Add(Str(Node, TEXT("id")), Instance->GetFName());
					Variables.Add(Instance->GetFName());
				}
				return Instance;
			};
			Context.Built = [&](const TSharedPtr<FJsonObject>& Node, UWidget* Widget)
			{
				if (Obj(Node, TEXT("logic")).IsValid())
				{
					LogicNodes.Add(Node);
				}
			};

			FFigmaBridgeWidgetBuilder Builder(MoveTemp(Context));
			TMap<FString, FName> ScreenNames;
			UWidgetSwitcher* Switcher = nullptr;

			// Top-level frames that something navigates to become screens.
			TArray<TSharedPtr<FJsonObject>> Screens;
			if (bTopLevel)
			{
				TSet<FString> Destinations;
				CollectDestinations(Root, Destinations);
				ForEachObject(Root, TEXT("children"), [&](const TSharedPtr<FJsonObject>& Child)
				{
					Screens.Add(Child);
				});
				const bool bNavigates = Screens.ContainsByPredicate([&](const TSharedPtr<FJsonObject>& Screen)
				{
					return Destinations.Contains(Str(Screen, TEXT("id")));
				});
				if (!bNavigates || Screens.Num() < 2)
				{
					Screens.Reset();
				}
			}

			if (Screens.Num() > 0)
			{
				Switcher = Tree->ConstructWidget<UWidgetSwitcher>(UWidgetSwitcher::StaticClass(), TEXT("Screens"));
				Variables.Add(Switcher->GetFName());
				for (const TSharedPtr<FJsonObject>& Screen : Screens)
				{
					// Each screen fits the screen on its own.
					const FName ScreenName = UniqueName(TEXT("Screen_") + FFigmaBridgeWidgetBuilder::SanitizeWidgetName(Str(Screen, TEXT("name"))), UScaleBox::StaticClass());
					UScaleBox* Fit = Tree->ConstructWidget<UScaleBox>(UScaleBox::StaticClass(), ScreenName);
					Fit->SetStretch(EStretch::ScaleToFit);
					Fit->SetStretchDirection(EStretchDirection::Both);
					Fit->SetContent(Builder.Build(Screen));
					Switcher->AddChild(Fit);
					ScreenNames.Add(Str(Screen, TEXT("id")), ScreenName);
				}
				Tree->RootWidget = Switcher;
				++Result.Screens;
			}
			else
			{
				UWidget* Design = Builder.Build(Root);
				if (bTopLevel)
				{
					// The design keeps its own proportions and is scaled to whatever
					// screen it is shown on: a 1920x1080 frame fills a 1080p screen
					// exactly, others grow or shrink to fit, centred.
					UScaleBox* FitToScreen = Tree->ConstructWidget<UScaleBox>(UScaleBox::StaticClass(), TEXT("FitToScreen"));
					FitToScreen->SetStretch(EStretch::ScaleToFit);
					FitToScreen->SetStretchDirection(EStretchDirection::Both);
					FitToScreen->SetContent(Design);
					Tree->RootWidget = FitToScreen;
				}
				else
				{
					Tree->RootWidget = Design;
				}
			}

			// Only what you would script is a variable: buttons, component
			// instances, "$" texts and the screen switcher.
			TArray<UWidget*> All;
			Tree->GetAllWidgets(All);
			for (UWidget* Widget : All)
			{
				Widget->bIsVariable = Variables.Contains(Widget->GetFName());
				if (Widget->GetOuter() != Tree)
				{
					Result.Warnings.Add(FString::Printf(TEXT("internal: %s (%s) is outside the widget tree, in %s"),
						*Widget->GetName(), *Widget->GetClass()->GetName(), *GetPathNameSafe(Widget->GetOuter())));
				}
			}

			FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(Blueprint);
			FKismetEditorUtilities::CompileBlueprint(Blueprint, EBlueprintCompileOptions::SkipGarbageCollection);

			if (UFigmaBridgeUserWidget* Defaults = Blueprint->GeneratedClass ? Cast<UFigmaBridgeUserWidget>(Blueprint->GeneratedClass->GetDefaultObject()) : nullptr)
			{
				Defaults->Modify();
				Defaults->FigmaWidgetNames = NewNames;
				Defaults->ScreenSwitcherName = Switcher ? Switcher->GetFName() : NAME_None;
				// A component whose root is a button passes its clicks on to the screen using it.
				const FName* RootClick = ClickNames.Find(Str(Root, TEXT("id")));
				Defaults->RootButtonName = !bTopLevel && RootClick ? *RootClick : NAME_None;
				// Preview top-level widgets at 1080p; components at their own size.
				Defaults->DesignSizeMode = bTopLevel ? EDesignPreviewSizeMode::Custom : EDesignPreviewSizeMode::Desired;
				Defaults->DesignTimeSize = FVector2D(1920.0, 1080.0);
			}
			LastTextNames = TextNames;

			// Logic: in a component, only nodes below its root (the root's own
			// logic belongs to each instance and is generated in the screen).
			TArray<FFigmaBridgeLogicSource> Sources;
			for (const TSharedPtr<FJsonObject>& Node : LogicNodes)
			{
				const FString Id = Str(Node, TEXT("id"));
				if (!bTopLevel && Id == Str(Root, TEXT("id")))
				{
					continue;
				}
				FFigmaBridgeLogicSource& Source = Sources.AddDefaulted_GetRef();
				Source.LayerName = Str(Node, TEXT("name"));
				Source.WidgetName = ClickNames.FindRef(Id);
				Source.Logic = Obj(Node, TEXT("logic"));
			}
			if (Sources.Num() > 0)
			{
				Result.LogicNodes += FFigmaBridgeLogicGenerator::Generate(Blueprint, Sources, ScreenNames, LayerNames, Result.Warnings);
				FKismetEditorUtilities::CompileBlueprint(Blueprint, EBlueprintCompileOptions::SkipGarbageCollection);
				Result.LogicGraphs += Sources.Num();
			}
		}

	private:
		/**
		 * The widget for a component instance: a Widget Blueprint per
		 * component, made from its first instance, then reused, with each
		 * instance's own text set through Text Overrides. Null when the
		 * instance's layers differ from the component's (it is then built in
		 * place instead).
		 */
		/** A gradient or shadow saved as a UI texture asset, once per distinct picture. */
		UTexture2D* GeneratedTexture(const FFigmaBridgePixels& Pixels)
		{
			if (UTexture2D** Existing = Generated.Find(Pixels.Key))
			{
				return *Existing;
			}
			if (Pixels.Pixels.Num() != Pixels.Width * Pixels.Height || Pixels.Width <= 0)
			{
				return nullptr;
			}
			const FString PackageName = Result.Folder / TEXT("Textures") / (TEXT("T_") + Pixels.Key);
			UPackage* Package = nullptr;
			UTexture2D* Texture = FindOrPreparePackage<UTexture2D>(PackageName, Package);
			const bool bNew = Texture == nullptr;
			if (bNew)
			{
				Texture = NewObject<UTexture2D>(Package, FName(*FPackageName::GetLongPackageAssetName(PackageName)), RF_Public | RF_Standalone);
				Texture->Source.Init(Pixels.Width, Pixels.Height, 1, 1, TSF_BGRA8, reinterpret_cast<const uint8*>(Pixels.Pixels.GetData()));
				Texture->LODGroup = TEXTUREGROUP_UI;
				Texture->CompressionSettings = TC_EditorIcon;
				Texture->MipGenSettings = TMGS_NoMipmaps;
				Texture->SRGB = true;
				Texture->NeverStream = true;
				Texture->PostEditChange();
				FinishAsset(Texture, true, Packages);
				++Result.Textures;
			}
			Generated.Add(Pixels.Key, Texture);
			return Texture;
		}

		/**
		 * Builds and compiles the component Widget Blueprints for every
		 * instance below Root (not Root itself), before Root's own widgets
		 * are made: compiling a component also recompiles the Blueprints that
		 * use it, which would throw away a half-built tree.
		 */
		void PrepareComponents(const TSharedPtr<FJsonObject>& Root)
		{
			ForEachObject(Root, TEXT("children"), [&](const TSharedPtr<FJsonObject>& Child)
			{
				const FString Key = Str(Child, TEXT("componentKey"));
				if (Str(Child, TEXT("type")) == TEXT("INSTANCE") && !Key.IsEmpty() && !Components.Contains(Key) && !Building.Contains(Key))
				{
					const FString Name = SanitizeAssetName(Str(Child, TEXT("name")));
					const FString Hash = FMD5::HashAnsiString(*Key).Left(6);
					const FString PackageName = Result.Folder / TEXT("Components") / FString::Printf(TEXT("WBP_%s_%s"), *Name, *Hash);
					bool bNew = false;
					if (UWidgetBlueprint* Blueprint = LoadOrCreateBlueprint(PackageName, bNew))
					{
						Building.Add(Key);
						BuildBlueprint(Blueprint, Child, /*bTopLevel*/ false);
						Building.Remove(Key);
						FinishAsset(Blueprint, bNew, Packages);
						++Result.Components;

						FComponentWidget& Added = Components.Add(Key);
						Added.Blueprint = Blueprint;
						Added.Signature = Signature(Child);
						CollectTexts(Child, TEXT(""), Added.SourceTexts);
						Added.TextNames = LastTextNames;
					}
				}
				// Instances that do not match their component are built in place,
				// so components further down are needed either way.
				PrepareComponents(Child);
			});
		}

		UFigmaBridgeUserWidget* BuildComponentInstance(UWidgetTree* Tree, const TSharedPtr<FJsonObject>& Node, TFunctionRef<FName(UClass*)> MakeName)
		{
			const FString Key = Str(Node, TEXT("componentKey"));
			FComponentWidget* Component = Key.IsEmpty() || Building.Contains(Key) ? nullptr : Components.Find(Key);
			if (!Component || Component->Signature != Signature(Node) || !Component->Blueprint->GeneratedClass)
			{
				return nullptr;
			}

			UClass* WidgetClass = Component->Blueprint->GeneratedClass;
			UFigmaBridgeUserWidget* Instance = Cast<UFigmaBridgeUserWidget>(
				Tree->ConstructWidget<UUserWidget>(TSubclassOf<UUserWidget>(WidgetClass), MakeName(WidgetClass)));
			if (!Instance)
			{
				return nullptr;
			}

			TMap<FString, TSharedPtr<FJsonObject>> Texts;
			CollectTexts(Node, TEXT(""), Texts);
			for (const TPair<FString, TSharedPtr<FJsonObject>>& Text : Texts)
			{
				const TSharedPtr<FJsonObject>* Source = Component->SourceTexts.Find(Text.Key);
				const FName* TextName = Component->TextNames.Find(Text.Key);
				if (Source && TextName && ShownText(*Source) != ShownText(Text.Value))
				{
					Instance->TextOverrides.Add(*TextName, FText::FromString(ShownText(Text.Value)));
				}
			}
			++Result.ComponentInstances;
			return Instance;
		}

		FFigmaBridgeImportResult& Result;
		TArray<UPackage*>& Packages;
		const TMap<FString, UTexture2D*>& Textures;
		const TMap<FString, UFont*>& FontsByFile;
		TMap<FString, FComponentWidget> Components;
		TMap<FString, UTexture2D*> Generated;
		TSet<FString> Building;
		TMap<FString, FName> LastTextNames;
	};
}

FString FFigmaBridgeImportResult::Describe() const
{
	if (!WidgetBlueprint)
	{
		return FString::Printf(TEXT("Import failed: %s"), *Error);
	}
	FString Text = FString::Printf(TEXT("Imported to %s: 1 Widget Blueprint, %d components (%d instances), %d textures, %d fonts"),
		*Folder, Components, ComponentInstances, Textures, Fonts);
	if (DownloadedFonts > 0)
	{
		Text += FString::Printf(TEXT("; %d font files downloaded from Google Fonts"), DownloadedFonts);
	}
	if (Screens > 0)
	{
		Text += TEXT("; screens switch with navigation");
	}
	if (LogicGraphs > 0)
	{
		Text += FString::Printf(TEXT("; %d logic graphs as %d Blueprint nodes"), LogicGraphs, LogicNodes);
	}
	for (const FString& Warning : Warnings)
	{
		Text += TEXT("\n  - ") + Warning;
	}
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
	const bool bDownload = GetDefault<UFigmaBridgeSettings>()->bDownloadMissingFonts;
	for (const FFontUse& Use : FontUses)
	{
		FFigmaBridgeFontFile File;
		bool bFound = FFigmaBridgeFontLibrary::FindSystemFont(Use.Family, Use.Weight, Use.bItalic, File);
		// A face of the family may be installed but not this weight: download the exact face then too.
		const bool bExact = bFound && File.Weight == Use.Weight && File.bItalic == Use.bItalic;
		if (!bExact && bDownload && DownloadGoogleFont(Use.Family, Use.Weight, Use.bItalic, Result))
		{
			bFound = FFigmaBridgeFontLibrary::FindSystemFont(Use.Family, Use.Weight, Use.bItalic, File);
		}
		if (!bFound)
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

	// ---- Widget Blueprints -------------------------------------------------
	FImportSession Session(Result, PackagesToSave, Textures, FontsByFile);
	const FString BlueprintPackageName = Result.Folder / (TEXT("WBP_") + DesignName);
	bool bNewBlueprint = false;
	UWidgetBlueprint* Blueprint = Session.LoadOrCreateBlueprint(BlueprintPackageName, bNewBlueprint);
	if (!Blueprint)
	{
		Result.Error = TEXT("the Widget Blueprint could not be created");
		return Result;
	}

	Session.BuildBlueprint(Blueprint, Root, /*bTopLevel*/ true);
	FinishAsset(Blueprint, bNewBlueprint, PackagesToSave);

	UEditorLoadingAndSavingUtils::SavePackages(PackagesToSave, /*bOnlyDirty*/ false);

	Result.WidgetBlueprint = Blueprint;
	return Result;
}
