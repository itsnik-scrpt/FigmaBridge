#include "FigmaBridgeJsonPatch.h"

#include "Dom/JsonObject.h"

namespace
{
	enum class EEdit : uint8 { Add, Remove, Replace };

	/** Splits an RFC 6901 pointer into unescaped reference tokens. "" is the whole document. */
	bool ParsePointer(const FString& Pointer, TArray<FString>& OutTokens, FString& OutError)
	{
		OutTokens.Reset();
		if (Pointer.IsEmpty())
		{
			return true;
		}
		if (Pointer[0] != TEXT('/'))
		{
			OutError = FString::Printf(TEXT("pointer '%s' must be empty or start with '/'"), *Pointer);
			return false;
		}
		Pointer.RightChop(1).ParseIntoArray(OutTokens, TEXT("/"), /*bCullEmpty*/ false);
		for (FString& Token : OutTokens)
		{
			// Order matters: "~01" must become "~1", not "/".
			Token.ReplaceInline(TEXT("~1"), TEXT("/"), ESearchCase::CaseSensitive);
			Token.ReplaceInline(TEXT("~0"), TEXT("~"), ESearchCase::CaseSensitive);
		}
		return true;
	}

	/** Parses an array index token. "-" (one past the end) is only valid when bAllowEnd is set. */
	bool ParseIndex(const FString& Token, int32 Num, bool bAllowEnd, int32& OutIndex, FString& OutError)
	{
		if (Token == TEXT("-"))
		{
			if (!bAllowEnd)
			{
				OutError = TEXT("'-' does not refer to an existing array element");
				return false;
			}
			OutIndex = Num;
			return true;
		}
		const bool bLeadingZero = Token.Len() > 1 && Token[0] == TEXT('0');
		if (Token.IsEmpty() || !Token.IsNumeric() || bLeadingZero || Token[0] == TEXT('-') || Token[0] == TEXT('+') || Token.Contains(TEXT(".")))
		{
			OutError = FString::Printf(TEXT("'%s' is not a valid array index"), *Token);
			return false;
		}
		OutIndex = FCString::Atoi(*Token);
		if (OutIndex < 0 || OutIndex > Num || (OutIndex == Num && !bAllowEnd))
		{
			OutError = FString::Printf(TEXT("array index %s is out of range (length %d)"), *Token, Num);
			return false;
		}
		return true;
	}

	TSharedPtr<FJsonValue> Resolve(const TSharedPtr<FJsonValue>& Root, const TArray<FString>& Tokens, FString& OutError)
	{
		TSharedPtr<FJsonValue> Node = Root;
		for (const FString& Token : Tokens)
		{
			if (Node.IsValid() && Node->Type == EJson::Object)
			{
				Node = Node->AsObject()->TryGetField(Token);
				if (!Node.IsValid())
				{
					OutError = FString::Printf(TEXT("member '%s' does not exist"), *Token);
					return nullptr;
				}
			}
			else if (Node.IsValid() && Node->Type == EJson::Array)
			{
				const TArray<TSharedPtr<FJsonValue>>& Items = Node->AsArray();
				int32 Index = 0;
				if (!ParseIndex(Token, Items.Num(), false, Index, OutError))
				{
					return nullptr;
				}
				Node = Items[Index];
			}
			else
			{
				OutError = FString::Printf(TEXT("cannot descend into a scalar at '%s'"), *Token);
				return nullptr;
			}
		}
		return Node;
	}

	/** Returns a copy of Node with the edit applied at Tokens[Depth..]; untouched subtrees are shared. */
	TSharedPtr<FJsonValue> Edit(
		const TSharedPtr<FJsonValue>& Node,
		const TArray<FString>& Tokens,
		int32 Depth,
		EEdit Kind,
		const TSharedPtr<FJsonValue>& Value,
		FString& OutError)
	{
		if (Depth == Tokens.Num())
		{
			// Only reachable for the empty pointer: the whole document.
			if (Kind == EEdit::Remove)
			{
				OutError = TEXT("the document root cannot be removed");
				return nullptr;
			}
			return Value;
		}

		const FString& Token = Tokens[Depth];
		const bool bLast = Depth == Tokens.Num() - 1;

		if (Node.IsValid() && Node->Type == EJson::Object)
		{
			const TSharedPtr<FJsonObject>& Object = Node->AsObject();
			TSharedPtr<FJsonObject> Copy = MakeShared<FJsonObject>();
			Copy->Values = Object->Values;

			if (bLast)
			{
				if (Kind != EEdit::Add && !Object->HasField(Token))
				{
					OutError = FString::Printf(TEXT("member '%s' does not exist"), *Token);
					return nullptr;
				}
				if (Kind == EEdit::Remove)
				{
					Copy->RemoveField(Token);
				}
				else
				{
					Copy->SetField(Token, Value);
				}
			}
			else
			{
				const TSharedPtr<FJsonValue> Child = Object->TryGetField(Token);
				if (!Child.IsValid())
				{
					OutError = FString::Printf(TEXT("member '%s' does not exist"), *Token);
					return nullptr;
				}
				const TSharedPtr<FJsonValue> NewChild = Edit(Child, Tokens, Depth + 1, Kind, Value, OutError);
				if (!NewChild.IsValid())
				{
					return nullptr;
				}
				Copy->SetField(Token, NewChild);
			}
			return MakeShared<FJsonValueObject>(Copy);
		}

		if (Node.IsValid() && Node->Type == EJson::Array)
		{
			TArray<TSharedPtr<FJsonValue>> Items = Node->AsArray();
			int32 Index = 0;
			if (!ParseIndex(Token, Items.Num(), bLast && Kind == EEdit::Add, Index, OutError))
			{
				return nullptr;
			}

			if (bLast)
			{
				if (Kind == EEdit::Add)
				{
					Items.Insert(Value, Index);
				}
				else if (Kind == EEdit::Remove)
				{
					Items.RemoveAt(Index);
				}
				else
				{
					Items[Index] = Value;
				}
			}
			else
			{
				const TSharedPtr<FJsonValue> NewChild = Edit(Items[Index], Tokens, Depth + 1, Kind, Value, OutError);
				if (!NewChild.IsValid())
				{
					return nullptr;
				}
				Items[Index] = NewChild;
			}
			return MakeShared<FJsonValueArray>(Items);
		}

		OutError = FString::Printf(TEXT("cannot descend into a scalar at '%s'"), *Token);
		return nullptr;
	}

	bool ApplyOne(const TSharedPtr<FJsonObject>& Operation, TSharedPtr<FJsonValue>& InOutDocument, FString& OutError)
	{
		FString Op, Path;
		if (!Operation.IsValid() || !Operation->TryGetStringField(TEXT("op"), Op) || !Operation->TryGetStringField(TEXT("path"), Path))
		{
			OutError = TEXT("operation needs string members 'op' and 'path'");
			return false;
		}

		TArray<FString> PathTokens;
		if (!ParsePointer(Path, PathTokens, OutError))
		{
			return false;
		}

		const TSharedPtr<FJsonValue> Value = Operation->TryGetField(TEXT("value"));
		const bool bNeedsValue = Op == TEXT("add") || Op == TEXT("replace") || Op == TEXT("test");
		if (bNeedsValue && !Value.IsValid())
		{
			OutError = FString::Printf(TEXT("'%s' needs a 'value'"), *Op);
			return false;
		}

		TSharedPtr<FJsonValue> Result;

		if (Op == TEXT("add"))
		{
			Result = Edit(InOutDocument, PathTokens, 0, EEdit::Add, Value, OutError);
		}
		else if (Op == TEXT("remove"))
		{
			Result = Edit(InOutDocument, PathTokens, 0, EEdit::Remove, nullptr, OutError);
		}
		else if (Op == TEXT("replace"))
		{
			Result = Edit(InOutDocument, PathTokens, 0, EEdit::Replace, Value, OutError);
		}
		else if (Op == TEXT("test"))
		{
			const TSharedPtr<FJsonValue> Actual = Resolve(InOutDocument, PathTokens, OutError);
			if (!Actual.IsValid())
			{
				return false;
			}
			if (!(*Actual == *Value))
			{
				OutError = FString::Printf(TEXT("test failed at '%s'"), *Path);
				return false;
			}
			return true;
		}
		else if (Op == TEXT("move") || Op == TEXT("copy"))
		{
			FString From;
			TArray<FString> FromTokens;
			if (!Operation->TryGetStringField(TEXT("from"), From))
			{
				OutError = FString::Printf(TEXT("'%s' needs a 'from'"), *Op);
				return false;
			}
			if (!ParsePointer(From, FromTokens, OutError))
			{
				return false;
			}
			const TSharedPtr<FJsonValue> Moved = Resolve(InOutDocument, FromTokens, OutError);
			if (!Moved.IsValid())
			{
				return false;
			}
			TSharedPtr<FJsonValue> Base = InOutDocument;
			if (Op == TEXT("move"))
			{
				if (From == Path)
				{
					return true;
				}
				if (Path.StartsWith(From + TEXT("/"), ESearchCase::CaseSensitive))
				{
					OutError = TEXT("a value cannot be moved into one of its own children");
					return false;
				}
				Base = Edit(InOutDocument, FromTokens, 0, EEdit::Remove, nullptr, OutError);
				if (!Base.IsValid())
				{
					return false;
				}
			}
			// Values are never mutated in place, so sharing the copied subtree is safe.
			Result = Edit(Base, PathTokens, 0, EEdit::Add, Moved, OutError);
		}
		else
		{
			OutError = FString::Printf(TEXT("unknown operation '%s'"), *Op);
			return false;
		}

		if (!Result.IsValid())
		{
			return false;
		}
		InOutDocument = Result;
		return true;
	}
}

bool FFigmaBridgeJsonPatch::Apply(
	const TSharedPtr<FJsonValue>& Document,
	const TArray<TSharedPtr<FJsonValue>>& Operations,
	TSharedPtr<FJsonValue>& OutDocument,
	FString& OutError)
{
	TSharedPtr<FJsonValue> Working = Document;
	for (int32 Index = 0; Index < Operations.Num(); ++Index)
	{
		const TSharedPtr<FJsonValue>& Entry = Operations[Index];
		const TSharedPtr<FJsonObject> Operation = (Entry.IsValid() && Entry->Type == EJson::Object) ? Entry->AsObject() : nullptr;
		FString Error;
		if (!ApplyOne(Operation, Working, Error))
		{
			OutError = FString::Printf(TEXT("operation %d: %s"), Index, *Error);
			return false;
		}
	}
	OutDocument = Working;
	return true;
}
