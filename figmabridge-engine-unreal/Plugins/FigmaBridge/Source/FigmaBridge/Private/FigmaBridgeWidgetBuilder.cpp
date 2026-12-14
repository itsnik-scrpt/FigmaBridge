#include "FigmaBridgeWidgetBuilder.h"

#include "Components/Border.h"
#include "Components/Button.h"
#include "Components/ButtonSlot.h"
#include "Components/CanvasPanel.h"
#include "Components/CanvasPanelSlot.h"
#include "Components/HorizontalBox.h"
#include "Components/Image.h"
#include "Components/Overlay.h"
#include "Components/OverlaySlot.h"
#include "Components/HorizontalBoxSlot.h"
#include "Components/SizeBox.h"
#include "Components/Spacer.h"
#include "Components/TextBlock.h"
#include "Components/VerticalBox.h"
#include "Components/VerticalBoxSlot.h"
#include "Components/WrapBox.h"
#include "Engine/Texture2D.h"
#include "Styling/SlateBrush.h"
#include "UObject/UObjectGlobals.h"

namespace
{
	// ---- JSON access -------------------------------------------------------

	TSharedPtr<FJsonObject> Obj(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key)
	{
		const TSharedPtr<FJsonObject>* Found = nullptr;
		if (Parent.IsValid() && Parent->TryGetObjectField(Key, Found))
		{
			return *Found;
		}
		return nullptr;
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

	double Num(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key, double Default = 0.0)
	{
		double Value = Default;
		if (Parent.IsValid())
		{
			Parent->TryGetNumberField(Key, Value);
		}
		return Value;
	}

	bool Flag(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key, bool Default)
	{
		bool Value = Default;
		if (Parent.IsValid())
		{
			Parent->TryGetBoolField(Key, Value);
		}
		return Value;
	}

	TArray<TSharedPtr<FJsonObject>> Objects(const TSharedPtr<FJsonObject>& Parent, const TCHAR* Key)
	{
		TArray<TSharedPtr<FJsonObject>> Result;
		const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
		if (Parent.IsValid() && Parent->TryGetArrayField(Key, Items))
		{
			for (const TSharedPtr<FJsonValue>& Item : *Items)
			{
				if (Item.IsValid() && Item->Type == EJson::Object)
				{
					Result.Add(Item->AsObject());
				}
			}
		}
		return Result;
	}

	// ---- Style -------------------------------------------------------------

	/** Figma colours are sRGB floats; Slate tints are linear. */
	FLinearColor ToColor(const TSharedPtr<FJsonObject>& Color, double Opacity)
	{
		const FColor Srgb(
			static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Num(Color, TEXT("r")) * 255.0), 0, 255)),
			static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Num(Color, TEXT("g")) * 255.0), 0, 255)),
			static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Num(Color, TEXT("b")) * 255.0), 0, 255)));
		FLinearColor Linear = FLinearColor::FromSRGBColor(Srgb);
		Linear.A = static_cast<float>(FMath::Clamp(Num(Color, TEXT("a"), 1.0) * Opacity, 0.0, 1.0));
		return Linear;
	}

	/** The topmost visible paint of a fills/strokes array (the IR lists them bottom to top). */
	TSharedPtr<FJsonObject> TopPaint(const TSharedPtr<FJsonObject>& Style, const TCHAR* Key)
	{
		const TArray<TSharedPtr<FJsonObject>> Paints = Objects(Style, Key);
		for (int32 Index = Paints.Num() - 1; Index >= 0; --Index)
		{
			if (Flag(Paints[Index], TEXT("visible"), true))
			{
				return Paints[Index];
			}
		}
		return nullptr;
	}

	/**
	 * A single colour for a paint. Gradients are not drawn yet: they are
	 * approximated by their first stop.
	 */
	bool PaintColor(const TSharedPtr<FJsonObject>& Paint, FLinearColor& OutColor)
	{
		if (!Paint.IsValid())
		{
			return false;
		}
		const FString Type = Str(Paint, TEXT("type"));
		const double Opacity = Num(Paint, TEXT("opacity"), 1.0);
		if (Type == TEXT("SOLID"))
		{
			OutColor = ToColor(Obj(Paint, TEXT("color")), Opacity);
			return true;
		}
		if (Type == TEXT("GRADIENT_LINEAR") || Type == TEXT("GRADIENT_RADIAL"))
		{
			const TArray<TSharedPtr<FJsonObject>> Stops = Objects(Paint, TEXT("gradientStops"));
			if (Stops.Num() > 0)
			{
				OutColor = ToColor(Obj(Stops[0], TEXT("color")), Opacity);
				return true;
			}
		}
		return false;
	}

	FVector4 CornerRadii(const TSharedPtr<FJsonObject>& Style)
	{
		const TSharedPtr<FJsonObject> PerCorner = Obj(Style, TEXT("cornerRadius"));
		if (PerCorner.IsValid())
		{
			return FVector4(
				Num(PerCorner, TEXT("topLeft")), Num(PerCorner, TEXT("topRight")),
				Num(PerCorner, TEXT("bottomRight")), Num(PerCorner, TEXT("bottomLeft")));
		}
		const double Uniform = Num(Style, TEXT("cornerRadius"));
		return FVector4(Uniform, Uniform, Uniform, Uniform);
	}

	/** A brush that shows a whole picture as it is, with its own transparency. */
	FSlateBrush PictureBrush(UTexture2D* Picture, FVector2D Size)
	{
		FSlateBrush Brush;
		Brush.DrawAs = ESlateBrushDrawType::Image;
		Brush.SetResourceObject(Picture);
		Brush.SetImageSize(Size);
		Brush.TintColor = FSlateColor(FLinearColor::White);
		return Brush;
	}

	/**
	 * InheritedRadii: the rounding of a clipping parent's corners this node
	 * touches. Slate clips to rectangles only, so a photo filling a rounded
	 * card is given the card's rounding instead of being cut by it.
	 */
	FSlateBrush MakeBrush(const TSharedPtr<FJsonObject>& Node, const FFigmaBridgeBuildContext& Context, FVector2D Size, const FVector4& InheritedRadii)
	{
		const TSharedPtr<FJsonObject> Style = Obj(Node, TEXT("style"));
		const TSharedPtr<FJsonObject> Fill = TopPaint(Style, TEXT("fills"));
		const TSharedPtr<FJsonObject> Stroke = TopPaint(Style, TEXT("strokes"));
		const float StrokeWeight = static_cast<float>(Num(Style, TEXT("strokeWeight")));

		FLinearColor StrokeColor = FLinearColor::Transparent;
		const bool bHasStroke = StrokeWeight > 0.0f && PaintColor(Stroke, StrokeColor);

		FVector4 Radii = CornerRadii(Style);
		if (Radii.X <= 0.0 && Radii.Y <= 0.0 && Radii.Z <= 0.0 && Radii.W <= 0.0)
		{
			Radii = InheritedRadii;
		}

		FSlateBrush Brush;
		Brush.DrawAs = ESlateBrushDrawType::RoundedBox;
		Brush.TintColor = FSlateColor(FLinearColor::Transparent);
		Brush.OutlineSettings = FSlateBrushOutlineSettings(
			Radii, FSlateColor(StrokeColor), bHasStroke ? StrokeWeight : 0.0f);

		// An image comes either from an IMAGE paint or from an IMAGE node's own reference.
		FString ImageHash;
		if (Fill.IsValid() && Str(Fill, TEXT("type")) == TEXT("IMAGE"))
		{
			ImageHash = Str(Fill, TEXT("imageHash"));
		}
		else if (!Fill.IsValid())
		{
			ImageHash = Str(Obj(Node, TEXT("image")), TEXT("imageHash"));
		}

		FLinearColor FillColor;
		FFigmaBridgePixels Gradient;
		if (ImageHash.IsEmpty() && Context.MakeTexture && FFigmaBridgeProcedural::RenderGradient(Fill, Size, Gradient))
		{
			if (UTexture2D* Texture = Context.MakeTexture(Gradient))
			{
				// Drawn as a texture inside the rounded box, so corners stay round.
				Brush.SetResourceObject(Texture);
				Brush.SetImageSize(Size);
				Brush.TintColor = FSlateColor(FLinearColor::White);
				return Brush;
			}
		}
		if (!ImageHash.IsEmpty())
		{
			if (UTexture2D* Texture = Context.FindTexture ? Context.FindTexture(ImageHash) : nullptr)
			{
				Brush.SetResourceObject(Texture);
				Brush.SetImageSize(Size);
				Brush.TintColor = FSlateColor(FLinearColor(1.0f, 1.0f, 1.0f, static_cast<float>(Num(Fill, TEXT("opacity"), 1.0))));
			}
		}
		else if (PaintColor(Fill, FillColor))
		{
			Brush.TintColor = FSlateColor(FillColor);
		}
		else if (!bHasStroke)
		{
			Brush.DrawAs = ESlateBrushDrawType::NoDrawType;
		}
		return Brush;
	}

	enum class EShade : uint8 { Hovered, Pressed, Disabled };

	/** A button state's brush, derived from the design's own look. */
	FSlateBrush Shade(const FSlateBrush& Normal, EShade State)
	{
		FSlateBrush Result = Normal;
		const FLinearColor Tint = Normal.TintColor.GetSpecifiedColor();

		if (State == EShade::Disabled)
		{
			Result.TintColor = FSlateColor(FLinearColor(Tint.R, Tint.G, Tint.B, Tint.A * 0.5f));
			return Result;
		}

		if (Normal.GetResourceObject() != nullptr)
		{
			// A picture can only be darkened by its tint.
			const float Factor = State == EShade::Hovered ? 0.9f : 0.78f;
			Result.TintColor = FSlateColor(FLinearColor(Tint.R * Factor, Tint.G * Factor, Tint.B * Factor, Tint.A));
		}
		else if (Tint.A < 0.01f)
		{
			// Outlined or bare buttons get a faint wash so the state shows.
			Result.DrawAs = ESlateBrushDrawType::RoundedBox;
			Result.TintColor = FSlateColor(FLinearColor(0.0f, 0.0f, 0.0f, State == EShade::Hovered ? 0.06f : 0.12f));
		}
		else
		{
			// Dark fills lighten on hover; light fills darken slightly. Pressed always darkens.
			const bool bDark = Tint.GetLuminance() < 0.35f;
			const FLinearColor Target = State == EShade::Hovered && bDark ? FLinearColor::White : FLinearColor::Black;
			const float Amount = State == EShade::Hovered ? (bDark ? 0.14f : 0.06f) : 0.16f;
			FLinearColor Mixed = FLinearColor::LerpUsingHSV(Tint, Target, 0.0f) * (1.0f - Amount) + Target * Amount;
			Mixed.A = Tint.A;
			Result.TintColor = FSlateColor(Mixed);
		}
		return Result;
	}

	/** Which of a parent's rounded corners a child rectangle sits in; the others come back as 0. */
	FVector4 TouchedCorners(const FVector4& ParentRadii, FVector2D ParentSize, FVector2D ChildPosition, FVector2D ChildSize)
	{
		const double Slack = 0.5;
		const bool bLeft = ChildPosition.X <= Slack;
		const bool bTop = ChildPosition.Y <= Slack;
		const bool bRight = ChildPosition.X + ChildSize.X >= ParentSize.X - Slack;
		const bool bBottom = ChildPosition.Y + ChildSize.Y >= ParentSize.Y - Slack;
		return FVector4(
			bTop && bLeft ? ParentRadii.X : 0.0,
			bTop && bRight ? ParentRadii.Y : 0.0,
			bBottom && bRight ? ParentRadii.Z : 0.0,
			bBottom && bLeft ? ParentRadii.W : 0.0);
	}

	FVector2D NodeSize(const TSharedPtr<FJsonObject>& Node)
	{
		const TSharedPtr<FJsonObject> Layout = Obj(Node, TEXT("layout"));
		return FVector2D(Num(Obj(Layout, TEXT("width")), TEXT("value")), Num(Obj(Layout, TEXT("height")), TEXT("value")));
	}

	EHorizontalAlignment ToHAlign(const FString& Align)
	{
		return Align == TEXT("CENTER") ? HAlign_Center : Align == TEXT("END") ? HAlign_Right : Align == TEXT("STRETCH") ? HAlign_Fill : HAlign_Left;
	}

	EVerticalAlignment ToVAlign(const FString& Align)
	{
		return Align == TEXT("CENTER") ? VAlign_Center : Align == TEXT("END") ? VAlign_Bottom : Align == TEXT("STRETCH") ? VAlign_Fill : VAlign_Top;
	}

	/** Letters, digits and underscores only, so the result is a valid object name. */
	FString SanitizeName(const FString& Name)
	{
		FString Result;
		for (const TCHAR Character : Name)
		{
			Result.AppendChar(FChar::IsAlnum(Character) && Character < 128 ? Character : TEXT('_'));
		}
		while (Result.ReplaceInline(TEXT("__"), TEXT("_")) > 0) {}
		Result.TrimCharInline(TEXT('_'), nullptr);
		if (Result.IsEmpty() || FChar::IsDigit(Result[0]))
		{
			Result = TEXT("Node_") + Result;
		}
		return Result.Left(48);
	}
}

FFigmaBridgeWidgetBuilder::FFigmaBridgeWidgetBuilder(FFigmaBridgeBuildContext InContext)
	: Context(MoveTemp(InContext))
{
}

UObject* FFigmaBridgeWidgetBuilder::NewWidgetObject(UClass* Class, const TSharedPtr<FJsonObject>& Node, const TCHAR* Suffix)
{
	FName Name = NAME_None;
	if (Context.bNameWidgets && Node.IsValid())
	{
		Name = Context.NameFor
			? Context.NameFor(Node, FString(Suffix), Class)
			: MakeUniqueObjectName(Context.Outer, Class, FName(*(SanitizeName(Str(Node, TEXT("name"))) + Suffix)));
	}
	return NewObject<UObject>(Context.Outer, Class, Name, Context.Flags);
}

FString FFigmaBridgeWidgetBuilder::SanitizeWidgetName(const FString& Name)
{
	return SanitizeName(Name);
}

template <typename WidgetType>
WidgetType* FFigmaBridgeWidgetBuilder::NewWidget(const TSharedPtr<FJsonObject>& Node, const TCHAR* Suffix)
{
	return CastChecked<WidgetType>(NewWidgetObject(WidgetType::StaticClass(), Node, Suffix));
}

UWidget* FFigmaBridgeWidgetBuilder::Build(const TSharedPtr<FJsonObject>& Node)
{
	// Set by the parent just before this call; consumed here so it never leaks to a sibling.
	const FVector4 Inherited = InheritedRadii;
	InheritedRadii = FVector4(0.0, 0.0, 0.0, 0.0);

	if (Context.Reuse)
	{
		if (UWidget* Existing = Context.Reuse(Node))
		{
			return Existing;
		}
	}

	const FString Type = Str(Node, TEXT("type"));
	if (Depth > 0 && Type == TEXT("INSTANCE") && Context.BuildInstance)
	{
		if (UWidget* Instance = Context.BuildInstance(Node))
		{
			if (Context.Built)
			{
				Context.Built(Node, Instance);
			}
			return Instance;
		}
	}

	struct FDepthScope
	{
		int32& Value;
		explicit FDepthScope(int32& InValue) : Value(InValue) { ++Value; }
		~FDepthScope() { --Value; }
	} DepthScope(Depth);

	const TSharedPtr<FJsonObject> Layout = Obj(Node, TEXT("layout"));
	const bool bIsText = Type == TEXT("TEXT") && Obj(Node, TEXT("text")).IsValid();

	// Shapes, and text with emoji, arrive with a picture of themselves. Use
	// it when it is here; until then text falls back to a text block.
	UTexture2D* Picture = nullptr;
	if ((bIsText || Type == TEXT("VECTOR")) && Context.FindTexture)
	{
		const FString PictureHash = Str(Obj(Node, TEXT("image")), TEXT("imageHash"));
		Picture = PictureHash.IsEmpty() ? nullptr : Context.FindTexture(PictureHash);
	}

	UWidget* Built = bIsText && !Picture ? BuildText(Node, Layout) : BuildContainer(Node, Layout, Picture, Inherited);

	// A clickable text (a link such as "Shop") becomes a bare button around the text.
	if (bIsText && !Picture && Str(Node, TEXT("role")) == TEXT("BUTTON"))
	{
		FSlateBrush Clear;
		Clear.DrawAs = ESlateBrushDrawType::NoDrawType;
		FSlateBrush Wash;
		Wash.DrawAs = ESlateBrushDrawType::RoundedBox;
		Wash.OutlineSettings = FSlateBrushOutlineSettings(4.0f);
		Wash.TintColor = FSlateColor(FLinearColor(0.0f, 0.0f, 0.0f, 0.06f));
		FButtonStyle Style;
		Style.SetNormal(Clear).SetHovered(Wash).SetPressed(Wash).SetDisabled(Clear)
			.SetNormalPadding(FMargin(0.0f)).SetPressedPadding(FMargin(0.0f));
		UButton* Button = NewWidget<UButton>(Node, TEXT("_Button"));
		Button->SetStyle(Style);
		if (UButtonSlot* ButtonSlot = Cast<UButtonSlot>(Button->SetContent(Built)))
		{
			ButtonSlot->SetPadding(FMargin(0.0f));
			ButtonSlot->SetHorizontalAlignment(HAlign_Fill);
			ButtonSlot->SetVerticalAlignment(VAlign_Fill);
		}
		Built = Button;
	}

	Built->SetRenderOpacity(static_cast<float>(FMath::Clamp(Num(Node, TEXT("opacity"), 1.0), 0.0, 1.0)));

	if (Context.Built)
	{
		Context.Built(Node, Built);
	}
	return Built;
}

UWidget* FFigmaBridgeWidgetBuilder::BuildText(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout)
{
	const TSharedPtr<FJsonObject> Text = Obj(Node, TEXT("text"));
	const double FontSize = FMath::Max(Num(Text, TEXT("fontSize"), 12.0), 1.0);

	FString Characters = Str(Text, TEXT("characters"));
	const FString Case = Str(Text, TEXT("textCase"));
	if (Case == TEXT("UPPER"))
	{
		Characters = Characters.ToUpper();
	}
	else if (Case == TEXT("LOWER"))
	{
		Characters = Characters.ToLower();
	}

	UTextBlock* Block = NewWidget<UTextBlock>(Node, TEXT("_Text"));
	Block->SetText(FText::FromString(Characters));

	const int32 Weight = FMath::RoundToInt(Num(Text, TEXT("fontWeight"), 400.0));
	const bool bItalic = Str(Text, TEXT("fontStyle")).Contains(TEXT("Italic"));

	FSlateFontInfo Font = Block->GetFont();
	if (const UObject* FontObject = Context.FindFont ? Context.FindFont(Str(Text, TEXT("fontFamily")), Weight, bItalic) : nullptr)
	{
		// The design's own font, with the one face that was resolved for it.
		Font.FontObject = FontObject;
		Font.TypefaceFontName = NAME_None;
	}
	else
	{
		// The engine's default font stands in, at the nearest weight it has.
		Font.TypefaceFontName = Weight >= 600
			? (bItalic ? FName(TEXT("BoldItalic")) : FName(TEXT("Bold")))
			: Weight <= 300 && !bItalic ? FName(TEXT("Light"))
			: (bItalic ? FName(TEXT("Italic")) : FName(TEXT("Regular")));
	}
	// Slate font sizes are points at 96 DPI; the design is in pixels.
	Font.Size = static_cast<float>(FontSize * 72.0 / 96.0);
	const TSharedPtr<FJsonObject> Spacing = Obj(Text, TEXT("letterSpacing"));
	const double SpacingValue = Num(Spacing, TEXT("value"));
	// Slate letter spacing is in thousandths of an em.
	Font.LetterSpacing = FMath::RoundToInt(Str(Spacing, TEXT("unit")) == TEXT("PERCENT") ? SpacingValue * 10.0 : SpacingValue / FontSize * 1000.0);
	Block->SetFont(Font);

	FLinearColor Color = FLinearColor::Black;
	const TArray<TSharedPtr<FJsonObject>> Fills = Objects(Text, TEXT("fills"));
	for (int32 Index = Fills.Num() - 1; Index >= 0; --Index)
	{
		if (Flag(Fills[Index], TEXT("visible"), true) && PaintColor(Fills[Index], Color))
		{
			break;
		}
	}
	Block->SetColorAndOpacity(FSlateColor(Color));

	const FString Align = Str(Text, TEXT("textAlignHorizontal"));
	Block->SetJustification(Align == TEXT("CENTER") ? ETextJustify::Center : Align == TEXT("RIGHT") ? ETextJustify::Right : ETextJustify::Left);

	// Anything but "auto width" has a fixed width that the text wraps inside.
	const bool bFixedWidth = Str(Text, TEXT("textAutoResize")) != TEXT("WIDTH_AND_HEIGHT");
	Block->SetAutoWrapText(bFixedWidth);

	USizeBox* Box = NewWidget<USizeBox>(Node);
	if (bFixedWidth && Str(Obj(Layout, TEXT("width")), TEXT("mode")) != TEXT("FILL_CONTAINER"))
	{
		Box->SetWidthOverride(static_cast<float>(Num(Obj(Layout, TEXT("width")), TEXT("value"))));
	}
	Box->SetContent(Block);
	return Box;
}

UWidget* FFigmaBridgeWidgetBuilder::BuildContainer(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout, UTexture2D* Picture, const FVector4& Inherited)
{
	const bool bClips = Flag(Node, TEXT("clipsContent"), false);
	const FString Mode = Str(Layout, TEXT("mode"));
	const bool bHorizontal = Mode == TEXT("HORIZONTAL");
	const bool bAutoLayout = bHorizontal || Mode == TEXT("VERTICAL");

	const TSharedPtr<FJsonObject> Width = Obj(Layout, TEXT("width"));
	const TSharedPtr<FJsonObject> Height = Obj(Layout, TEXT("height"));
	const FVector2D Size(Num(Width, TEXT("value")), Num(Height, TEXT("value")));

	TArray<TSharedPtr<FJsonObject>> Children;
	if (!Picture)
	{
		for (const TSharedPtr<FJsonObject>& Child : Objects(Node, TEXT("children")))
		{
			if (Flag(Child, TEXT("visible"), true))
			{
				Children.Add(Child);
			}
		}
	}

	const FSlateBrush Brush = Picture ? PictureBrush(Picture, Size) : MakeBrush(Node, Context, Size, Inherited);
	UWidget* Content = nullptr;
	FMargin ContentPadding(0.0f);

	// The rounding children of a clipping node take on where they reach its corners.
	const FVector4 ClipRadii = bClips ? Brush.OutlineSettings.CornerRadii : FVector4(0.0, 0.0, 0.0, 0.0);
	const bool bRoundedClip = bClips && !Picture && (ClipRadii.X > 0.0 || ClipRadii.Y > 0.0 || ClipRadii.Z > 0.0 || ClipRadii.W > 0.0);

	if (Children.Num() > 0 && bAutoLayout)
	{
		const TSharedPtr<FJsonObject> Padding = Obj(Layout, TEXT("padding"));
		ContentPadding = FMargin(
			static_cast<float>(Num(Padding, TEXT("left"))), static_cast<float>(Num(Padding, TEXT("top"))),
			static_cast<float>(Num(Padding, TEXT("right"))), static_cast<float>(Num(Padding, TEXT("bottom"))));

		const float Spacing = static_cast<float>(Num(Layout, TEXT("itemSpacing")));
		const FString PrimaryAlign = Str(Layout, TEXT("primaryAxisAlign"));
		const FString CounterAlign = Str(Layout, TEXT("counterAxisAlign"));

		if (bHorizontal && Str(Layout, TEXT("layoutWrap")) == TEXT("WRAP"))
		{
			UWrapBox* Wrap = NewWidget<UWrapBox>(Node, TEXT("_Wrap"));
			Wrap->SetInnerSlotPadding(FVector2D(Spacing, Num(Layout, TEXT("counterAxisSpacing"), Spacing)));
			for (const TSharedPtr<FJsonObject>& Child : Children)
			{
				Wrap->AddChildToWrapBox(Build(Child));
			}
			Content = Wrap;
		}
		else
		{
			UPanelWidget* Box = bHorizontal
				? static_cast<UPanelWidget*>(NewWidget<UHorizontalBox>(Node, TEXT("_Row")))
				: static_cast<UPanelWidget*>(NewWidget<UVerticalBox>(Node, TEXT("_Column")));

			const TCHAR* PrimaryKey = bHorizontal ? TEXT("width") : TEXT("height");
			const TCHAR* CounterKey = bHorizontal ? TEXT("height") : TEXT("width");

			bool bAnyFill = false;
			for (const TSharedPtr<FJsonObject>& Child : Children)
			{
				bAnyFill |= Str(Obj(Obj(Child, TEXT("layout")), PrimaryKey), TEXT("mode")) == TEXT("FILL_CONTAINER");
			}

			auto AddToBox = [&](UWidget* Widget, bool bFill, const FString& CrossAlign, float LeadingGap)
			{
				const FSlateChildSize SlotSize(bFill ? ESlateSizeRule::Fill : ESlateSizeRule::Automatic);
				if (bHorizontal)
				{
					UHorizontalBoxSlot* BoxSlot = CastChecked<UHorizontalBox>(Box)->AddChildToHorizontalBox(Widget);
					BoxSlot->SetSize(SlotSize);
					BoxSlot->SetHorizontalAlignment(HAlign_Fill);
					BoxSlot->SetVerticalAlignment(ToVAlign(CrossAlign));
					BoxSlot->SetPadding(FMargin(LeadingGap, 0.0f, 0.0f, 0.0f));
				}
				else
				{
					UVerticalBoxSlot* BoxSlot = CastChecked<UVerticalBox>(Box)->AddChildToVerticalBox(Widget);
					BoxSlot->SetSize(SlotSize);
					BoxSlot->SetHorizontalAlignment(ToHAlign(CrossAlign));
					BoxSlot->SetVerticalAlignment(VAlign_Fill);
					BoxSlot->SetPadding(FMargin(0.0f, LeadingGap, 0.0f, 0.0f));
				}
			};

			// Boxes always pack from the start, so free space on the primary
			// axis is distributed with stretching spacers.
			auto AddSpacer = [&]()
			{
				AddToBox(NewWidget<USpacer>(), true, TEXT("START"), 0.0f);
			};
			const bool bSpacers = !bAnyFill;

			if (bSpacers && (PrimaryAlign == TEXT("CENTER") || PrimaryAlign == TEXT("END")))
			{
				AddSpacer();
			}
			// Where each child sits, roughly, for the clipping corners: boxes
			// lay children out from the start, separated by the spacing.
			double Cursor = bHorizontal ? ContentPadding.Left : ContentPadding.Top;
			for (int32 Index = 0; Index < Children.Num(); ++Index)
			{
				const TSharedPtr<FJsonObject> ChildLayout = Obj(Children[Index], TEXT("layout"));
				const FVector2D ChildSize = NodeSize(Children[Index]);
				if (bRoundedClip)
				{
					const FVector2D ChildPosition = bHorizontal
						? FVector2D(Cursor, ContentPadding.Top)
						: FVector2D(ContentPadding.Left, Cursor);
					InheritedRadii = TouchedCorners(ClipRadii, Size, ChildPosition, ChildSize);
				}
				Cursor += (bHorizontal ? ChildSize.X : ChildSize.Y) + Spacing;
				const bool bFill = Str(Obj(ChildLayout, PrimaryKey), TEXT("mode")) == TEXT("FILL_CONTAINER");
				const bool bStretch = Str(Obj(ChildLayout, CounterKey), TEXT("mode")) == TEXT("FILL_CONTAINER");
				if (Index > 0 && bSpacers && PrimaryAlign == TEXT("SPACE_BETWEEN"))
				{
					AddSpacer();
				}
				AddToBox(Build(Children[Index]), bFill, bStretch ? FString(TEXT("STRETCH")) : CounterAlign, Index > 0 ? Spacing : 0.0f);
			}
			if (bSpacers && PrimaryAlign == TEXT("CENTER"))
			{
				AddSpacer();
			}
			Content = Box;
		}
	}
	else if (Children.Num() > 0)
	{
		// No auto-layout: children sit at their own offsets.
		UCanvasPanel* Canvas = NewWidget<UCanvasPanel>(Node, TEXT("_Canvas"));
		for (const TSharedPtr<FJsonObject>& Child : Children)
		{
			const TSharedPtr<FJsonObject> Position = Obj(Obj(Child, TEXT("layout")), TEXT("position"));
			if (bRoundedClip)
			{
				InheritedRadii = TouchedCorners(ClipRadii, Size, FVector2D(Num(Position, TEXT("x")), Num(Position, TEXT("y"))), NodeSize(Child));
			}
			UCanvasPanelSlot* CanvasSlot = Canvas->AddChildToCanvas(Build(Child));
			CanvasSlot->SetAnchors(FAnchors(0.0f, 0.0f, 0.0f, 0.0f));
			CanvasSlot->SetPosition(FVector2D(Num(Position, TEXT("x")), Num(Position, TEXT("y"))));
			// The child's own size box carries its size.
			CanvasSlot->SetAutoSize(true);
		}
		Content = Canvas;
	}

	// The node's own surface: a UMG Button for layers the plugin recognised
	// as buttons, so they are clickable with hover and pressed states;
	// otherwise a Border.
	UWidget* Surface = nullptr;
	if (Str(Node, TEXT("role")) == TEXT("BUTTON"))
	{
		// Hovered, pressed and disabled come from the component's variants
		// when the design has them, and are derived from the normal look otherwise.
		const TSharedPtr<FJsonObject> States = Obj(Node, TEXT("stateStyles"));
		auto StateBrush = [&](const TCHAR* Key, EShade Fallback) -> FSlateBrush
		{
			const TSharedPtr<FJsonObject> StateStyle = Picture ? nullptr : Obj(States, Key);
			if (!StateStyle.IsValid())
			{
				return Shade(Brush, Fallback);
			}
			TSharedPtr<FJsonObject> Variant = MakeShared<FJsonObject>();
			Variant->Values = Node->Values;
			Variant->SetObjectField(TEXT("style"), StateStyle);
			return MakeBrush(Variant, Context, Size, Inherited);
		};
		FButtonStyle Style;
		Style.SetNormal(Brush)
			.SetHovered(StateBrush(TEXT("hovered"), EShade::Hovered))
			.SetPressed(StateBrush(TEXT("pressed"), EShade::Pressed))
			.SetDisabled(StateBrush(TEXT("disabled"), EShade::Disabled))
			.SetNormalPadding(FMargin(0.0f))
			.SetPressedPadding(FMargin(0.0f));

		UButton* Button = NewWidget<UButton>(Node, TEXT("_Button"));
		Button->SetStyle(Style);
		if (Content)
		{
			UButtonSlot* ButtonSlot = Cast<UButtonSlot>(Button->SetContent(Content));
			if (ButtonSlot)
			{
				ButtonSlot->SetPadding(ContentPadding);
				ButtonSlot->SetHorizontalAlignment(HAlign_Fill);
				ButtonSlot->SetVerticalAlignment(VAlign_Fill);
			}
		}
		Surface = Button;
	}
	else
	{
		UBorder* Background = NewWidget<UBorder>(Node, TEXT("_Fill"));
		Background->SetBrush(Brush);
		Background->SetBrushColor(FLinearColor::White);
		Background->SetHorizontalAlignment(HAlign_Fill);
		Background->SetVerticalAlignment(VAlign_Fill);
		Background->SetPadding(ContentPadding);
		Background->SetContent(Content);
		Surface = Background;
	}

	// Auto-layout containers may hug their content; canvases and leaves have
	// no content size of their own, so they always take the size from the IR.
	USizeBox* Box = NewWidget<USizeBox>(Node);
	const bool bNeedsSize = !bAutoLayout || Children.Num() == 0;
	const FString WidthMode = Str(Width, TEXT("mode"));
	const FString HeightMode = Str(Height, TEXT("mode"));
	if (WidthMode == TEXT("FIXED") || (bNeedsSize && WidthMode != TEXT("FILL_CONTAINER")))
	{
		Box->SetWidthOverride(static_cast<float>(Size.X));
	}
	if (HeightMode == TEXT("FIXED") || (bNeedsSize && HeightMode != TEXT("FILL_CONTAINER")))
	{
		Box->SetHeightOverride(static_cast<float>(Size.Y));
	}
	if (bClips)
	{
		// Rectangular clip; rounded corners are handled by the children's own rounding.
		Surface->SetClipping(EWidgetClipping::ClipToBounds);
	}

	// Drop shadows: a blurred picture behind the surface, drawn larger than
	// the node and offset. A render transform draws outside the node's box
	// without changing the layout, as a shadow should.
	UWidget* Shadowed = Surface;
	if (!Picture && Context.MakeTexture)
	{
		UOverlay* Stack = nullptr;
		for (const TSharedPtr<FJsonObject>& Effect : Objects(Obj(Node, TEXT("style")), TEXT("effects")))
		{
			if (Str(Effect, TEXT("type")) != TEXT("DROP_SHADOW") || !Flag(Effect, TEXT("visible"), true) || Size.X < 1.0 || Size.Y < 1.0)
			{
				continue;
			}
			const TSharedPtr<FJsonObject> Color = Obj(Effect, TEXT("color"));
			const FColor ShadowColor(
				static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Num(Color, TEXT("r")) * 255.0), 0, 255)),
				static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Num(Color, TEXT("g")) * 255.0), 0, 255)),
				static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Num(Color, TEXT("b")) * 255.0), 0, 255)),
				static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Num(Color, TEXT("a"), 1.0) * 255.0), 0, 255)));
			FFigmaBridgePixels Pixels;
			float Margin = 0.0f;
			FFigmaBridgeProcedural::RenderShadow(Size, Brush.OutlineSettings.CornerRadii, static_cast<float>(Num(Effect, TEXT("radius"))),
				static_cast<float>(Num(Effect, TEXT("spread"))), ShadowColor, Pixels, Margin);
			UTexture2D* Texture = Context.MakeTexture(Pixels);
			if (!Texture)
			{
				continue;
			}
			if (!Stack)
			{
				Stack = NewWidget<UOverlay>(Node, TEXT("_Shadowed"));
			}
			UImage* Shadow = NewWidget<UImage>(Node, TEXT("_Shadow"));
			FSlateBrush ShadowBrush;
			ShadowBrush.DrawAs = ESlateBrushDrawType::Image;
			ShadowBrush.SetResourceObject(Texture);
			ShadowBrush.SetImageSize(Size);
			Shadow->SetBrush(ShadowBrush);
			Shadow->SetVisibility(ESlateVisibility::HitTestInvisible);
			const TSharedPtr<FJsonObject> Offset = Obj(Effect, TEXT("offset"));
			FWidgetTransform Transform;
			Transform.Translation = FVector2D(Num(Offset, TEXT("x")), Num(Offset, TEXT("y")));
			Transform.Scale = FVector2D((Size.X + 2.0 * Margin) / Size.X, (Size.Y + 2.0 * Margin) / Size.Y);
			Shadow->SetRenderTransform(Transform);
			Shadow->SetRenderTransformPivot(FVector2D(0.5, 0.5));
			UOverlaySlot* ShadowSlot = Stack->AddChildToOverlay(Shadow);
			ShadowSlot->SetHorizontalAlignment(HAlign_Fill);
			ShadowSlot->SetVerticalAlignment(VAlign_Fill);
		}
		if (Stack)
		{
			UOverlaySlot* SurfaceSlot = Stack->AddChildToOverlay(Surface);
			SurfaceSlot->SetHorizontalAlignment(HAlign_Fill);
			SurfaceSlot->SetVerticalAlignment(VAlign_Fill);
			Shadowed = Stack;
		}
	}

	Box->SetContent(Shadowed);
	return Box;
}
