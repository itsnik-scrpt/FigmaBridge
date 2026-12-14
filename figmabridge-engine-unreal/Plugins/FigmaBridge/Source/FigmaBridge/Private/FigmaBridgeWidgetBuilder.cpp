#include "FigmaBridgeWidgetBuilder.h"

#include "Components/Border.h"
#include "Components/CanvasPanel.h"
#include "Components/CanvasPanelSlot.h"
#include "Components/HorizontalBox.h"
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

	FSlateBrush MakeBrush(const TSharedPtr<FJsonObject>& Node, const FFigmaBridgeBuildContext& Context, FVector2D Size)
	{
		const TSharedPtr<FJsonObject> Style = Obj(Node, TEXT("style"));
		const TSharedPtr<FJsonObject> Fill = TopPaint(Style, TEXT("fills"));
		const TSharedPtr<FJsonObject> Stroke = TopPaint(Style, TEXT("strokes"));
		const float StrokeWeight = static_cast<float>(Num(Style, TEXT("strokeWeight")));

		FLinearColor StrokeColor = FLinearColor::Transparent;
		const bool bHasStroke = StrokeWeight > 0.0f && PaintColor(Stroke, StrokeColor);

		FSlateBrush Brush;
		Brush.DrawAs = ESlateBrushDrawType::RoundedBox;
		Brush.TintColor = FSlateColor(FLinearColor::Transparent);
		Brush.OutlineSettings = FSlateBrushOutlineSettings(
			CornerRadii(Style), FSlateColor(StrokeColor), bHasStroke ? StrokeWeight : 0.0f);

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
		Name = MakeUniqueObjectName(Context.Outer, Class, FName(*(SanitizeName(Str(Node, TEXT("name"))) + Suffix)));
	}
	return NewObject<UObject>(Context.Outer, Class, Name, Context.Flags);
}

template <typename WidgetType>
WidgetType* FFigmaBridgeWidgetBuilder::NewWidget(const TSharedPtr<FJsonObject>& Node, const TCHAR* Suffix)
{
	return CastChecked<WidgetType>(NewWidgetObject(WidgetType::StaticClass(), Node, Suffix));
}

UWidget* FFigmaBridgeWidgetBuilder::Build(const TSharedPtr<FJsonObject>& Node)
{
	if (Context.Reuse)
	{
		if (UWidget* Existing = Context.Reuse(Node))
		{
			return Existing;
		}
	}

	const TSharedPtr<FJsonObject> Layout = Obj(Node, TEXT("layout"));
	const FString Type = Str(Node, TEXT("type"));
	const bool bIsText = Type == TEXT("TEXT") && Obj(Node, TEXT("text")).IsValid();

	// Shapes, and text with emoji, arrive with a picture of themselves. Use
	// it when it is here; until then text falls back to a text block.
	UTexture2D* Picture = nullptr;
	if ((bIsText || Type == TEXT("VECTOR")) && Context.FindTexture)
	{
		const FString PictureHash = Str(Obj(Node, TEXT("image")), TEXT("imageHash"));
		Picture = PictureHash.IsEmpty() ? nullptr : Context.FindTexture(PictureHash);
	}

	UWidget* Built = bIsText && !Picture ? BuildText(Node, Layout) : BuildContainer(Node, Layout, Picture);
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

UWidget* FFigmaBridgeWidgetBuilder::BuildContainer(const TSharedPtr<FJsonObject>& Node, const TSharedPtr<FJsonObject>& Layout, UTexture2D* Picture)
{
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

	UBorder* Background = NewWidget<UBorder>(Node, TEXT("_Fill"));
	Background->SetBrush(Picture ? PictureBrush(Picture, Size) : MakeBrush(Node, Context, Size));
	Background->SetBrushColor(FLinearColor::White);
	Background->SetHorizontalAlignment(HAlign_Fill);
	Background->SetVerticalAlignment(VAlign_Fill);
	Background->SetPadding(FMargin(0.0f));

	if (Children.Num() > 0 && bAutoLayout)
	{
		const TSharedPtr<FJsonObject> Padding = Obj(Layout, TEXT("padding"));
		Background->SetPadding(FMargin(
			static_cast<float>(Num(Padding, TEXT("left"))), static_cast<float>(Num(Padding, TEXT("top"))),
			static_cast<float>(Num(Padding, TEXT("right"))), static_cast<float>(Num(Padding, TEXT("bottom")))));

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
			Background->SetContent(Wrap);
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
			for (int32 Index = 0; Index < Children.Num(); ++Index)
			{
				const TSharedPtr<FJsonObject> ChildLayout = Obj(Children[Index], TEXT("layout"));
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
			Background->SetContent(Box);
		}
	}
	else if (Children.Num() > 0)
	{
		// No auto-layout: children sit at their own offsets.
		UCanvasPanel* Canvas = NewWidget<UCanvasPanel>(Node, TEXT("_Canvas"));
		for (const TSharedPtr<FJsonObject>& Child : Children)
		{
			const TSharedPtr<FJsonObject> Position = Obj(Obj(Child, TEXT("layout")), TEXT("position"));
			UCanvasPanelSlot* CanvasSlot = Canvas->AddChildToCanvas(Build(Child));
			CanvasSlot->SetAnchors(FAnchors(0.0f, 0.0f, 0.0f, 0.0f));
			CanvasSlot->SetPosition(FVector2D(Num(Position, TEXT("x")), Num(Position, TEXT("y"))));
			// The child's own size box carries its size.
			CanvasSlot->SetAutoSize(true);
		}
		Background->SetContent(Canvas);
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
	Box->SetContent(Background);
	return Box;
}
