#include "FigmaBridgeLogicGenerator.h"

#include "FigmaBridgeUserWidget.h"
#include "FigmaBridgeWidgetBuilder.h"

#include "EdGraph/EdGraph.h"
#include "EdGraphNode_Comment.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_CallFunction.h"
#include "K2Node_ComponentBoundEvent.h"
#include "K2Node_CustomEvent.h"
#include "K2Node_ExecutionSequence.h"
#include "Kismet/KismetSystemLibrary.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "WidgetBlueprint.h"

namespace
{
	const FName LogicGraphName(TEXT("FigmaBridge Logic"));

	/** Figma graph units are a bit tighter than Blueprint ones. */
	const double Spread = 1.35;

	FString Str(const TSharedPtr<FJsonObject>& Object, const TCHAR* Key)
	{
		FString Value;
		if (Object.IsValid())
		{
			Object->TryGetStringField(Key, Value);
		}
		return Value;
	}

	double Num(const TSharedPtr<FJsonObject>& Object, const TCHAR* Key, double Default = 0.0)
	{
		double Value = Default;
		if (Object.IsValid())
		{
			Object->TryGetNumberField(Key, Value);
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

	FName DelegateFor(const FString& Event)
	{
		if (Event == TEXT("PRESSED")) return TEXT("OnPressed");
		if (Event == TEXT("RELEASED")) return TEXT("OnReleased");
		if (Event == TEXT("HOVERED")) return TEXT("OnHovered");
		if (Event == TEXT("UNHOVERED")) return TEXT("OnUnhovered");
		return TEXT("OnClicked");
	}

	UEdGraph* FindOrCreateLogicGraph(UWidgetBlueprint* Blueprint)
	{
		for (UEdGraph* Graph : Blueprint->UbergraphPages)
		{
			if (Graph && Graph->GetFName() == LogicGraphName)
			{
				// Rebuilt on every import: anything in it came from FigmaBridge.
				TArray<UEdGraphNode*> Old = Graph->Nodes;
				for (UEdGraphNode* Node : Old)
				{
					Graph->RemoveNode(Node);
				}
				return Graph;
			}
		}
		UEdGraph* Graph = FBlueprintEditorUtils::CreateNewGraph(Blueprint, LogicGraphName, UEdGraph::StaticClass(), UEdGraphSchema_K2::StaticClass());
		FBlueprintEditorUtils::AddUbergraphPage(Blueprint, Graph);
		return Graph;
	}

	UK2Node_CallFunction* MakeCall(UEdGraph& Graph, UFunction* Function, int32 X, int32 Y)
	{
		FGraphNodeCreator<UK2Node_CallFunction> Creator(Graph);
		UK2Node_CallFunction* Node = Creator.CreateNode(false);
		Node->SetFromFunction(Function);
		Node->NodePosX = X;
		Node->NodePosY = Y;
		Creator.Finalize();
		return Node;
	}

	void SetPin(UEdGraphNode* Node, const TCHAR* PinName, const FString& Value)
	{
		if (UEdGraphPin* Pin = Node ? Node->FindPin(PinName) : nullptr)
		{
			GetDefault<UEdGraphSchema_K2>()->TrySetDefaultValue(*Pin, Value);
		}
	}

	/** Adds the Custom Events the graphs call to the Event Graph, unless they exist. */
	void EnsureCustomEvents(UWidgetBlueprint* Blueprint, const TArray<FFigmaBridgeLogicSource>& Sources)
	{
		UEdGraph* EventGraph = FBlueprintEditorUtils::FindEventGraph(Blueprint);
		if (!EventGraph)
		{
			return;
		}

		TSet<FName> Existing;
		int32 LowestY = 0;
		for (const UEdGraph* Graph : Blueprint->UbergraphPages)
		{
			for (const UEdGraphNode* Node : Graph->Nodes)
			{
				if (const UK2Node_CustomEvent* Custom = Cast<UK2Node_CustomEvent>(Node))
				{
					Existing.Add(Custom->CustomFunctionName);
				}
				if (Graph == EventGraph)
				{
					LowestY = FMath::Max(LowestY, Node->NodePosY + 200);
				}
			}
		}

		int32 Y = LowestY;
		for (const FFigmaBridgeLogicSource& Source : Sources)
		{
			for (const TSharedPtr<FJsonObject>& Node : Objects(Source.Logic, TEXT("nodes")))
			{
				const TSharedPtr<FJsonObject>* Action = nullptr;
				if (!Node->TryGetObjectField(TEXT("action"), Action) || Str(*Action, TEXT("action")) != TEXT("EVENT"))
				{
					continue;
				}
				const FName EventName(*Str(*Action, TEXT("eventName")));
				if (EventName.IsNone() || Existing.Contains(EventName))
				{
					continue;
				}
				Existing.Add(EventName);

				FGraphNodeCreator<UK2Node_CustomEvent> Creator(*EventGraph);
				UK2Node_CustomEvent* Custom = Creator.CreateNode(false);
				Custom->CustomFunctionName = EventName;
				Custom->NodePosX = 0;
				Custom->NodePosY = Y;
				Custom->NodeComment = FString::Printf(TEXT("Called by \"%s\" in Figma. Add your logic here."), *Source.LayerName);
				Custom->bCommentBubbleVisible = true;
				Creator.Finalize();
				Y += 220;
			}
		}
	}
}

int32 FFigmaBridgeLogicGenerator::Generate(
	UWidgetBlueprint* Blueprint,
	const TArray<FFigmaBridgeLogicSource>& Sources,
	const TMap<FString, FName>& ScreenNames,
	const TMap<FString, FName>& LayerNames,
	TArray<FString>& OutWarnings)
{
	if (!Blueprint)
	{
		return 0;
	}

	// Custom events first, then compile, so calls to them can reference them directly.
	EnsureCustomEvents(Blueprint, Sources);
	FKismetEditorUtilities::CompileBlueprint(Blueprint, EBlueprintCompileOptions::SkipGarbageCollection);

	UEdGraph* Graph = FindOrCreateLogicGraph(Blueprint);
	const UEdGraphSchema_K2* Schema = GetDefault<UEdGraphSchema_K2>();
	UClass* Skeleton = Blueprint->SkeletonGeneratedClass ? Blueprint->SkeletonGeneratedClass : Blueprint->GeneratedClass;
	UClass* Base = UFigmaBridgeUserWidget::StaticClass();
	int32 Created = 0;
	int32 OffsetY = 0;

	for (const FFigmaBridgeLogicSource& Source : Sources)
	{
		FObjectProperty* WidgetProperty = Skeleton ? FindFProperty<FObjectProperty>(Skeleton, Source.WidgetName) : nullptr;
		if (!WidgetProperty)
		{
			OutWarnings.Add(FString::Printf(TEXT("\"%s\": its widget %s is not a variable, so its logic was skipped"), *Source.LayerName, *Source.WidgetName.ToString()));
			continue;
		}

		const TArray<TSharedPtr<FJsonObject>> Nodes = Objects(Source.Logic, TEXT("nodes"));
		double MinX = TNumericLimits<double>::Max(), MinY = TNumericLimits<double>::Max(), MaxX = TNumericLimits<double>::Lowest(), MaxY = TNumericLimits<double>::Lowest();
		for (const TSharedPtr<FJsonObject>& Node : Nodes)
		{
			MinX = FMath::Min(MinX, Num(Node, TEXT("x")));
			MinY = FMath::Min(MinY, Num(Node, TEXT("y")));
			MaxX = FMath::Max(MaxX, Num(Node, TEXT("x")));
			MaxY = FMath::Max(MaxY, Num(Node, TEXT("y")));
		}
		if (Nodes.Num() == 0)
		{
			continue;
		}
		auto Place = [&](const TSharedPtr<FJsonObject>& Node, int32& OutX, int32& OutY)
		{
			OutX = FMath::RoundToInt((Num(Node, TEXT("x")) - MinX) * Spread);
			OutY = FMath::RoundToInt((Num(Node, TEXT("y")) - MinY) * Spread) + OffsetY + 60;
		};

		TMap<FString, UEdGraphNode*> Made;
		for (const TSharedPtr<FJsonObject>& Node : Nodes)
		{
			const FString Id = Str(Node, TEXT("id"));
			int32 X = 0, Y = 0;
			Place(Node, X, Y);
			UEdGraphNode* NewNode = nullptr;

			const FString Event = Str(Node, TEXT("event"));
			const TSharedPtr<FJsonObject>* ActionObject = nullptr;
			double Delay = 0.0;
			double Steps = 0.0;
			FString Print;

			if (!Event.IsEmpty())
			{
				const FName DelegateName = DelegateFor(Event);
				const FMulticastDelegateProperty* Delegate = FindFProperty<FMulticastDelegateProperty>(WidgetProperty->PropertyClass, DelegateName);
				if (!Delegate)
				{
					OutWarnings.Add(FString::Printf(TEXT("\"%s\": %s has no %s event"), *Source.LayerName, *Source.WidgetName.ToString(), *DelegateName.ToString()));
					continue;
				}
				if (FKismetEditorUtilities::FindBoundEventForComponent(Blueprint, DelegateName, Source.WidgetName))
				{
					OutWarnings.Add(FString::Printf(TEXT("\"%s\": %s (%s) is already handled in your own graph, so the Figma version was skipped"),
						*Source.LayerName, *DelegateName.ToString(), *Source.WidgetName.ToString()));
					continue;
				}
				FGraphNodeCreator<UK2Node_ComponentBoundEvent> Creator(*Graph);
				UK2Node_ComponentBoundEvent* Bound = Creator.CreateNode(false);
				Bound->InitializeComponentBoundEventParams(WidgetProperty, Delegate);
				Bound->NodePosX = X;
				Bound->NodePosY = Y;
				Creator.Finalize();
				NewNode = Bound;
			}
			else if (Node->TryGetObjectField(TEXT("action"), ActionObject))
			{
				const TSharedPtr<FJsonObject>& Action = *ActionObject;
				const FString Kind = Str(Action, TEXT("action"));
				auto CallBase = [&](const TCHAR* Function) { return MakeCall(*Graph, Base->FindFunctionByName(Function), X, Y); };
				auto Screen = [&]() -> FString
				{
					const FName* Name = ScreenNames.Find(Str(Action, TEXT("destinationId")));
					if (Name)
					{
						return Name->ToString();
					}
					OutWarnings.Add(FString::Printf(TEXT("\"%s\": screen \"%s\" is not in this import; sync the whole page"), *Source.LayerName, *Str(Action, TEXT("destinationName"))));
					return FFigmaBridgeWidgetBuilder::SanitizeWidgetName(Str(Action, TEXT("destinationName")));
				};

				if (Kind == TEXT("NAVIGATE") || Kind == TEXT("OVERLAY"))
				{
					NewNode = CallBase(Kind == TEXT("NAVIGATE") ? TEXT("GoToScreen") : TEXT("OpenOverlay"));
					SetPin(NewNode, TEXT("ScreenName"), Screen());
				}
				else if (Kind == TEXT("BACK") || Kind == TEXT("CLOSE_OVERLAY"))
				{
					NewNode = CallBase(Kind == TEXT("BACK") ? TEXT("GoBack") : TEXT("CloseOverlay"));
				}
				else if (Kind == TEXT("SET_VISIBILITY"))
				{
					NewNode = CallBase(TEXT("SetLayerVisibility"));
					const FName* Layer = LayerNames.Find(Str(Action, TEXT("targetId")));
					if (!Layer)
					{
						OutWarnings.Add(FString::Printf(TEXT("\"%s\": layer \"%s\" is not in this import"), *Source.LayerName, *Str(Action, TEXT("targetName"))));
					}
					SetPin(NewNode, TEXT("LayerName"), Layer ? Layer->ToString() : FFigmaBridgeWidgetBuilder::SanitizeWidgetName(Str(Action, TEXT("targetName"))));
					const FString Visibility = Str(Action, TEXT("visibility"));
					SetPin(NewNode, TEXT("Change"), Visibility == TEXT("SHOW") ? TEXT("Show") : Visibility == TEXT("HIDE") ? TEXT("Hide") : TEXT("Toggle"));
				}
				else if (Kind == TEXT("OPEN_URL"))
				{
					NewNode = CallBase(TEXT("OpenWebPage"));
					SetPin(NewNode, TEXT("Url"), Str(Action, TEXT("url")));
				}
				else if (Kind == TEXT("OPEN_LEVEL"))
				{
					NewNode = CallBase(TEXT("OpenLevelByName"));
					SetPin(NewNode, TEXT("LevelName"), Str(Action, TEXT("levelName")));
				}
				else if (Kind == TEXT("QUIT"))
				{
					NewNode = CallBase(TEXT("QuitTheGame"));
				}
				else if (Kind == TEXT("EVENT"))
				{
					// Call the Custom Event itself, as you would by hand.
					const FName EventName(*Str(Action, TEXT("eventName")));
					UFunction* Custom = Skeleton->FindFunctionByName(EventName);
					if (Custom)
					{
						NewNode = MakeCall(*Graph, Custom, X, Y);
					}
					else
					{
						NewNode = CallBase(TEXT("CallBlueprintEvent"));
						SetPin(NewNode, TEXT("EventName"), EventName.ToString());
					}
				}
			}
			else if (Node->TryGetNumberField(TEXT("delay"), Delay))
			{
				NewNode = MakeCall(*Graph, UKismetSystemLibrary::StaticClass()->FindFunctionByName(TEXT("Delay")), X, Y);
				SetPin(NewNode, TEXT("Duration"), FString::SanitizeFloat(Delay));
			}
			else if (Node->TryGetNumberField(TEXT("sequence"), Steps))
			{
				FGraphNodeCreator<UK2Node_ExecutionSequence> Creator(*Graph);
				UK2Node_ExecutionSequence* Sequence = Creator.CreateNode(false);
				Sequence->NodePosX = X;
				Sequence->NodePosY = Y;
				Creator.Finalize();
				for (int32 Extra = 2; Extra < FMath::RoundToInt(Steps); ++Extra)
				{
					Sequence->AddInputPin();
				}
				NewNode = Sequence;
			}
			else if (Node->TryGetStringField(TEXT("print"), Print))
			{
				NewNode = MakeCall(*Graph, UKismetSystemLibrary::StaticClass()->FindFunctionByName(TEXT("PrintString")), X, Y);
				SetPin(NewNode, TEXT("InString"), Print);
			}

			if (NewNode)
			{
				Made.Add(Id, NewNode);
				++Created;
			}
		}

		for (const TSharedPtr<FJsonObject>& Link : Objects(Source.Logic, TEXT("links")))
		{
			UEdGraphNode* From = Made.FindRef(Str(Link, TEXT("from")));
			UEdGraphNode* To = Made.FindRef(Str(Link, TEXT("to")));
			if (!From || !To)
			{
				continue;
			}
			const FString FromPin = Str(Link, TEXT("fromPin"));
			UEdGraphPin* Out = nullptr;
			if (UK2Node_ExecutionSequence* Sequence = Cast<UK2Node_ExecutionSequence>(From))
			{
				Out = Sequence->GetThenPinGivenIndex(FCString::Atoi(*FromPin.RightChop(5)));
			}
			else
			{
				Out = From->FindPin(UEdGraphSchema_K2::PN_Then);
			}
			UEdGraphPin* In = To->FindPin(UEdGraphSchema_K2::PN_Execute);
			if (Out && In)
			{
				Schema->TryCreateConnection(Out, In);
			}
		}

		// Frame this layer's nodes, titled with the layer's name.
		FGraphNodeCreator<UEdGraphNode_Comment> CommentCreator(*Graph);
		UEdGraphNode_Comment* Comment = CommentCreator.CreateNode(false);
		Comment->NodeComment = FString::Printf(TEXT("%s  (from Figma)"), *Source.LayerName);
		Comment->NodePosX = -60;
		Comment->NodePosY = OffsetY;
		Comment->NodeWidth = FMath::RoundToInt((MaxX - MinX) * Spread) + 420;
		Comment->NodeHeight = FMath::RoundToInt((MaxY - MinY) * Spread) + 260;
		Comment->CommentColor = FLinearColor(0.12f, 0.24f, 0.55f);
		CommentCreator.Finalize();

		OffsetY += Comment->NodeHeight + 120;
	}

	FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(Blueprint);
	return Created;
}
