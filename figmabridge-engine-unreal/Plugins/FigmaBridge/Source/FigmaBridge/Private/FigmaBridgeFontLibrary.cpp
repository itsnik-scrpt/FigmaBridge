#include "FigmaBridgeFontLibrary.h"

#include "HAL/FileManager.h"
#include "HAL/PlatformMisc.h"
#include "Misc/Paths.h"

#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#include "Windows/WindowsHWrapper.h"
#include "Windows/HideWindowsPlatformTypes.h"
#endif

namespace
{
	struct FInstalledFace
	{
		/** Lower-case display name without the "(TrueType)" suffix, e.g. "inter semi bold italic". */
		FString Name;
		FString Path;
		int32 SubFaceIndex = 0;
	};

	/** Weight for the style words left after the family name; -1 if they are not a known style. */
	int32 WeightFromStyleWords(const FString& Words)
	{
		static const TMap<FString, int32> Known = {
			{TEXT(""), 400}, {TEXT("regular"), 400}, {TEXT("normal"), 400}, {TEXT("book"), 400}, {TEXT("roman"), 400},
			{TEXT("thin"), 100}, {TEXT("hairline"), 100},
			{TEXT("extralight"), 200}, {TEXT("ultralight"), 200},
			{TEXT("light"), 300}, {TEXT("semilight"), 350},
			{TEXT("medium"), 500},
			{TEXT("semibold"), 600}, {TEXT("demibold"), 600}, {TEXT("demi"), 600},
			{TEXT("bold"), 700},
			{TEXT("extrabold"), 800}, {TEXT("ultrabold"), 800},
			{TEXT("black"), 900}, {TEXT("heavy"), 900},
			// A variable font file renders its default instance.
			{TEXT("variable"), 400},
		};
		const int32* Found = Known.Find(Words);
		return Found ? *Found : -1;
	}

#if PLATFORM_WINDOWS
	void ReadFontRegistry(HKEY Root, const FString& FontsDirectory, TArray<FInstalledFace>& OutFaces)
	{
		HKEY Key = nullptr;
		if (RegOpenKeyExW(Root, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts", 0, KEY_READ, &Key) != ERROR_SUCCESS)
		{
			return;
		}
		for (DWORD Index = 0;; ++Index)
		{
			WCHAR ValueName[512];
			DWORD ValueNameLength = UE_ARRAY_COUNT(ValueName);
			WCHAR Data[1024];
			DWORD DataBytes = sizeof(Data) - sizeof(WCHAR);
			DWORD Type = 0;
			const LONG Result = RegEnumValueW(Key, Index, ValueName, &ValueNameLength, nullptr, &Type, reinterpret_cast<LPBYTE>(Data), &DataBytes);
			if (Result == ERROR_NO_MORE_ITEMS)
			{
				break;
			}
			if (Result != ERROR_SUCCESS || Type != REG_SZ)
			{
				continue;
			}
			Data[DataBytes / sizeof(WCHAR)] = 0;

			FString File(Data);
			const FString Extension = FPaths::GetExtension(File).ToLower();
			if (Extension != TEXT("ttf") && Extension != TEXT("otf") && Extension != TEXT("ttc"))
			{
				continue;
			}
			if (FPaths::IsRelative(File))
			{
				File = FontsDirectory / File;
			}

			// "Inter Bold (TrueType)", or "Cambria & Cambria Math (TrueType)" for a collection.
			FString Display(ValueName);
			int32 Suffix = INDEX_NONE;
			if (Display.FindLastChar(TEXT('('), Suffix))
			{
				Display.LeftInline(Suffix);
			}
			TArray<FString> Names;
			Display.ParseIntoArray(Names, TEXT(" & "));
			for (int32 Face = 0; Face < Names.Num(); ++Face)
			{
				FInstalledFace& Entry = OutFaces.AddDefaulted_GetRef();
				Entry.Name = Names[Face].TrimStartAndEnd().ToLower();
				Entry.Path = File;
				Entry.SubFaceIndex = Face;
			}
		}
		RegCloseKey(Key);
	}
#endif

	const TArray<FInstalledFace>& InstalledFaces()
	{
		static TArray<FInstalledFace> Faces;
		static bool bRead = false;
		if (!bRead)
		{
			bRead = true;
#if PLATFORM_WINDOWS
			// Fonts installed for everyone, then fonts installed for this user only.
			ReadFontRegistry(HKEY_LOCAL_MACHINE, FPlatformMisc::GetEnvironmentVariable(TEXT("WINDIR")) / TEXT("Fonts"), Faces);
			ReadFontRegistry(HKEY_CURRENT_USER, FPlatformMisc::GetEnvironmentVariable(TEXT("LOCALAPPDATA")) / TEXT("Microsoft/Windows/Fonts"), Faces);
#endif
		}
		return Faces;
	}
}

namespace
{
	/** Lower case, letters and digits only: "Open Sans" and "OpenSans" compare equal. */
	FString Compact(const FString& Text)
	{
		FString Result;
		for (const TCHAR Character : Text.ToLower())
		{
			if (FChar::IsAlnum(Character))
			{
				Result.AppendChar(Character);
			}
		}
		return Result;
	}

	/**
	 * Font files in the project's Fonts folder, named the way font downloads
	 * are: "Inter-SemiBold.ttf", "Newsreader_18pt-Italic.ttf",
	 * "Inter-VariableFont_opsz,wght.ttf". Read on every call, so files dropped
	 * in while the editor is open are picked up.
	 */
	TArray<FInstalledFace> ProjectFaces()
	{
		TArray<FInstalledFace> Faces;
		const FString Directory = FPaths::ProjectDir() / TEXT("Fonts");
		TArray<FString> Files;
		IFileManager::Get().FindFilesRecursive(Files, *Directory, TEXT("*.*"), true, false);
		for (const FString& File : Files)
		{
			const FString Extension = FPaths::GetExtension(File).ToLower();
			if (Extension == TEXT("ttf") || Extension == TEXT("otf"))
			{
				FInstalledFace& Face = Faces.AddDefaulted_GetRef();
				Face.Name = FPaths::GetBaseFilename(File).ToLower();
				Face.Path = File;
			}
		}
		return Faces;
	}

	/** Splits a face name into family and style if it is a face of Wanted (compacted); false otherwise. */
	bool MatchFace(const FInstalledFace& Face, const FString& Wanted, int32& OutWeight, bool& OutItalic, bool& OutVariable)
	{
		const FString Name = Compact(Face.Name);
		// What follows the family name must be a style, or this is another
		// family that merely starts the same ("Segoe UI" vs "Segoe UI Symbol").
		if (!Name.StartsWith(Wanted, ESearchCase::CaseSensitive))
		{
			return false;
		}
		FString Style = Name.RightChop(Wanted.Len());

		// Optical-size prefix of static downloads: "18pt", "72pt".
		int32 Digits = 0;
		while (Digits < Style.Len() && FChar::IsDigit(Style[Digits]))
		{
			++Digits;
		}
		if (Digits > 0 && Style.Mid(Digits, 2) == TEXT("pt"))
		{
			Style.RightChopInline(Digits + 2);
		}

		OutItalic = Style.Contains(TEXT("italic")) || Style.Contains(TEXT("oblique"));
		Style.ReplaceInline(TEXT("italic"), TEXT(""));
		Style.ReplaceInline(TEXT("oblique"), TEXT(""));
		OutVariable = Style.Contains(TEXT("variable"));
		if (OutVariable)
		{
			Style = TEXT("variable");
		}
		OutWeight = WeightFromStyleWords(Style);
		return OutWeight >= 0;
	}
}

bool FFigmaBridgeFontLibrary::FindSystemFont(const FString& Family, int32 Weight, bool bItalic, FFigmaBridgeFontFile& OutFile)
{
	const FString Wanted = Compact(Family);
	if (Wanted.IsEmpty())
	{
		return false;
	}

	// The project's own font files win over installed ones.
	TArray<FInstalledFace> Candidates = ProjectFaces();
	const int32 ProjectCount = Candidates.Num();
	Candidates.Append(InstalledFaces());

	int32 BestScore = MAX_int32;
	for (int32 Index = 0; Index < Candidates.Num(); ++Index)
	{
		const FInstalledFace& Face = Candidates[Index];
		int32 FaceWeight = 400;
		bool bFaceItalic = false;
		bool bVariable = false;
		if (!MatchFace(Face, Wanted, FaceWeight, bFaceItalic, bVariable))
		{
			continue;
		}

		const int32 Score = FMath::Abs(FaceWeight - Weight) + (bFaceItalic != bItalic ? 1000 : 0) + (bVariable ? 50 : 0) + (Index >= ProjectCount ? 1 : 0);
		if (Score < BestScore)
		{
			BestScore = Score;
			OutFile.Path = Face.Path;
			OutFile.SubFaceIndex = Face.SubFaceIndex;
			OutFile.Weight = FaceWeight;
			OutFile.bItalic = bFaceItalic;
			const FString StyleWords = FString::Printf(TEXT("%s%s"),
				bVariable ? TEXT("Variable") : *FString::FromInt(FaceWeight), bFaceItalic ? TEXT(" Italic") : TEXT(""));
			OutFile.StyleName = StyleWords;
		}
	}
	return BestScore != MAX_int32;
}
