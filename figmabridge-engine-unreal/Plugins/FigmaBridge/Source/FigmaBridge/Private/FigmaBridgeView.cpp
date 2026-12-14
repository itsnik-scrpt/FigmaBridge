#include "FigmaBridgeView.h"

#include "FigmaBridgeSubsystem.h"
#include "FigmaBridgeWidgetBuilder.h"

#include "Components/Border.h"
#include "Engine/Engine.h"
#include "Engine/Texture2D.h"
#include "Styling/SlateBrush.h"
#include "Widgets/SWidget.h"

#define LOCTEXT_NAMESPACE "FigmaBridge"

// ---------------------------------------------------------------------------
// UFigmaBridgeView
// ---------------------------------------------------------------------------

void UFigmaBridgeView::BeginDestroy()
{
	if (UFigmaBridgeSubsystem* Bound = Subsystem.Get())
	{
		Bound->OnDocumentChanged.Remove(DocumentChangedHandle);
	}
	Super::BeginDestroy();
}

void UFigmaBridgeView::EnsureHost()
{
	if (!Host)
	{
		Host = NewObject<UBorder>(this);
		FSlateBrush Empty;
		Empty.DrawAs = ESlateBrushDrawType::NoDrawType;
		Host->SetBrush(Empty);
		Host->SetPadding(FMargin(0.0f));
		// Keep the design at its own size instead of stretching it to the host.
		Host->SetHorizontalAlignment(HAlign_Left);
		Host->SetVerticalAlignment(VAlign_Top);
	}
	if (!Subsystem.IsValid() && GEngine)
	{
		Subsystem = GEngine->GetEngineSubsystem<UFigmaBridgeSubsystem>();
		if (UFigmaBridgeSubsystem* Bound = Subsystem.Get())
		{
			DocumentChangedHandle = Bound->OnDocumentChanged.AddUObject(this, &UFigmaBridgeView::Refresh);
		}
	}
}

TSharedRef<SWidget> UFigmaBridgeView::TakeWidget()
{
	EnsureHost();
	Refresh();
	return Host->TakeWidget();
}

void UFigmaBridgeView::ReleaseSlate()
{
	if (Host)
	{
		Host->ReleaseSlateResources(true);
	}
}

void UFigmaBridgeView::Refresh()
{
	EnsureHost();
	BuiltCount = 0;
	ReusedCount = 0;

	UFigmaBridgeSubsystem* Bound = Subsystem.Get();
	const TSharedPtr<FJsonObject> Document = Bound ? Bound->GetDocument() : nullptr;
	const TSharedPtr<FJsonObject>* Root = nullptr;
	const bool bHasRoot = Document.IsValid() && Document->TryGetObjectField(TEXT("root"), Root);

	// A new image can change how any node with an image fill looks.
	if (Bound && Bound->GetAssetRevision() != CachedAssetRevision)
	{
		Cache.Reset();
		CachedAssetRevision = Bound->GetAssetRevision();
	}

	FFigmaBridgeBuildContext Context;
	Context.Outer = this;
	Context.FindTexture = [Bound](const FString& Hash) { return Bound ? Bound->FindTexture(Hash) : nullptr; };
	Context.MakeTexture = [Bound](const FFigmaBridgePixels& Pixels) -> UTexture2D*
	{
		return Bound ? Bound->GetGeneratedTexture(Pixels) : nullptr;
	};
	Context.FindFont = [Bound](const FString& Family, int32 Weight, bool bItalic) -> const UObject*
	{
		return Bound ? Bound->ResolveFont(Family, Weight, bItalic) : nullptr;
	};
	// Same node object as last time means nothing below it changed.
	Context.Reuse = [this](const TSharedPtr<FJsonObject>& Node) -> UWidget*
	{
		if (const FCacheEntry* Entry = Cache.Find(Node.Get()))
		{
			if (UWidget* Existing = Entry->Widget.Get())
			{
				Existing->RemoveFromParent();
				KeepSubtree(Node);
				++ReusedCount;
				return Existing;
			}
		}
		return nullptr;
	};
	Context.Built = [this](const TSharedPtr<FJsonObject>& Node, UWidget* Widget)
	{
		FCacheEntry Entry;
		Entry.Node = Node;
		Entry.Widget = Widget;
		NextCache.Add(Node.Get(), Entry);
		++BuiltCount;
	};

	NextCache.Reset();
	UWidget* Content = bHasRoot ? FFigmaBridgeWidgetBuilder(MoveTemp(Context)).Build(*Root) : nullptr;
	Cache = MoveTemp(NextCache);
	NextCache.Reset();

	if (Host->GetContent() != Content)
	{
		Host->SetContent(Content);
	}
}

void UFigmaBridgeView::KeepSubtree(const TSharedPtr<FJsonObject>& Node)
{
	if (const FCacheEntry* Entry = Cache.Find(Node.Get()))
	{
		NextCache.Add(Node.Get(), *Entry);
	}
	const TArray<TSharedPtr<FJsonValue>>* Children = nullptr;
	if (Node->TryGetArrayField(TEXT("children"), Children))
	{
		for (const TSharedPtr<FJsonValue>& Child : *Children)
		{
			if (Child.IsValid() && Child->Type == EJson::Object)
			{
				KeepSubtree(Child->AsObject());
			}
		}
	}
}

// ---------------------------------------------------------------------------
// UFigmaBridgeWidget
// ---------------------------------------------------------------------------

TSharedRef<SWidget> UFigmaBridgeWidget::RebuildWidget()
{
	if (!View)
	{
		View = NewObject<UFigmaBridgeView>(this);
	}
	return View->TakeWidget();
}

void UFigmaBridgeWidget::ReleaseSlateResources(bool bReleaseChildren)
{
	Super::ReleaseSlateResources(bReleaseChildren);
	if (View)
	{
		View->ReleaseSlate();
	}
}

#if WITH_EDITOR
const FText UFigmaBridgeWidget::GetPaletteCategory()
{
	return LOCTEXT("PaletteCategory", "FigmaBridge");
}
#endif

#undef LOCTEXT_NAMESPACE
