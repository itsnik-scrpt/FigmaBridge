#include "FigmaBridgeProcedural.h"

#include "Misc/SecureHash.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

namespace
{
	double Num(const TSharedPtr<FJsonObject>& Object, const TCHAR* Key, double Default = 0.0)
	{
		double Value = Default;
		if (Object.IsValid())
		{
			Object->TryGetNumberField(Key, Value);
		}
		return Value;
	}

	struct FStop
	{
		double Position;
		FLinearColor Color; // sRGB components, not linear: Figma blends gradients in sRGB.
	};

	FLinearColor StopColor(const TArray<FStop>& Stops, double T)
	{
		if (T <= Stops[0].Position)
		{
			return Stops[0].Color;
		}
		for (int32 Index = 1; Index < Stops.Num(); ++Index)
		{
			if (T <= Stops[Index].Position)
			{
				const double Span = Stops[Index].Position - Stops[Index - 1].Position;
				const float Alpha = Span > 1e-9 ? static_cast<float>((T - Stops[Index - 1].Position) / Span) : 1.0f;
				return FMath::Lerp(Stops[Index - 1].Color, Stops[Index].Color, Alpha);
			}
		}
		return Stops.Last().Color;
	}

	FColor ToColor(const FLinearColor& Srgb)
	{
		return FColor(
			static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Srgb.R * 255.0f), 0, 255)),
			static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Srgb.G * 255.0f), 0, 255)),
			static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Srgb.B * 255.0f), 0, 255)),
			static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Srgb.A * 255.0f), 0, 255)));
	}

	/** Picture size for a node of Size: its proportions, at most MaxSide, at least 2. */
	FIntPoint PictureSize(FVector2D Size)
	{
		const double Longest = FMath::Max3(Size.X, Size.Y, 1.0);
		const double Scale = FMath::Min(1.0, FFigmaBridgeProcedural::MaxSide / Longest);
		return FIntPoint(FMath::Max(2, FMath::CeilToInt(Size.X * Scale)), FMath::Max(2, FMath::CeilToInt(Size.Y * Scale)));
	}

	FString Hash(const FString& Text)
	{
		return FMD5::HashAnsiString(*Text);
	}

	/** Complementary error function (Abramowitz-Stegun 7.1.26), good to 1e-7. */
	double Erfc(double X)
	{
		const double Z = FMath::Abs(X);
		const double T = 1.0 / (1.0 + 0.3275911 * Z);
		const double Poly = T * (0.254829592 + T * (-0.284496736 + T * (1.421413741 + T * (-1.453152027 + T * 1.061405429))));
		const double Value = Poly * FMath::Exp(-Z * Z);
		return X >= 0.0 ? Value : 2.0 - Value;
	}

	/** Signed distance from P to a box of half-size Half centred at the origin with per-corner radii (negative inside). */
	double RoundedBoxDistance(FVector2D P, FVector2D Half, const FVector4& Radii)
	{
		// Slate order: top-left, top-right, bottom-right, bottom-left; y grows downwards.
		const double Radius = P.X < 0.0 ? (P.Y < 0.0 ? Radii.X : Radii.W) : (P.Y < 0.0 ? Radii.Y : Radii.Z);
		const double R = FMath::Min(Radius, FMath::Min(Half.X, Half.Y));
		const FVector2D Q(FMath::Abs(P.X) - Half.X + R, FMath::Abs(P.Y) - Half.Y + R);
		const FVector2D Outside(FMath::Max(Q.X, 0.0), FMath::Max(Q.Y, 0.0));
		return Outside.Size() + FMath::Min(FMath::Max(Q.X, Q.Y), 0.0) - R;
	}
}

bool FFigmaBridgeProcedural::RenderGradient(const TSharedPtr<FJsonObject>& Paint, FVector2D Size, FFigmaBridgePixels& Out)
{
	FString Type;
	if (!Paint.IsValid() || !Paint->TryGetStringField(TEXT("type"), Type) || (Type != TEXT("GRADIENT_LINEAR") && Type != TEXT("GRADIENT_RADIAL")))
	{
		return false;
	}
	const bool bRadial = Type == TEXT("GRADIENT_RADIAL");
	const double Opacity = Num(Paint, TEXT("opacity"), 1.0);

	TArray<FStop> Stops;
	const TArray<TSharedPtr<FJsonValue>>* StopValues = nullptr;
	if (Paint->TryGetArrayField(TEXT("gradientStops"), StopValues))
	{
		for (const TSharedPtr<FJsonValue>& Value : *StopValues)
		{
			const TSharedPtr<FJsonObject> Stop = Value.IsValid() ? Value->AsObject() : nullptr;
			const TSharedPtr<FJsonObject>* Color = nullptr;
			if (Stop.IsValid() && Stop->TryGetObjectField(TEXT("color"), Color))
			{
				Stops.Add({ Num(Stop, TEXT("position")), FLinearColor(
					static_cast<float>(Num(*Color, TEXT("r"))), static_cast<float>(Num(*Color, TEXT("g"))),
					static_cast<float>(Num(*Color, TEXT("b"))), static_cast<float>(Num(*Color, TEXT("a"), 1.0) * Opacity)) });
			}
		}
	}
	if (Stops.Num() == 0)
	{
		return false;
	}
	Stops.Sort([](const FStop& A, const FStop& B) { return A.Position < B.Position; });

	// Figma's transform maps the node's unit box (u, v) into gradient space:
	// x = a*u + c*v + tx, y = b*u + d*v + ty. A linear gradient runs along x
	// from 0 to 1; a radial one spreads from (0.5, 0.5) with radius 0.5.
	double T[6] = { 1, 0, 0, 1, 0, 0 };
	const TArray<TSharedPtr<FJsonValue>>* Transform = nullptr;
	if (Paint->TryGetArrayField(TEXT("gradientTransform"), Transform) && Transform->Num() == 6)
	{
		for (int32 Index = 0; Index < 6; ++Index)
		{
			T[Index] = (*Transform)[Index]->AsNumber();
		}
	}

	const FIntPoint Pixels = PictureSize(Size);
	Out.Width = Pixels.X;
	Out.Height = Pixels.Y;
	Out.Pixels.SetNumUninitialized(Pixels.X * Pixels.Y);
	for (int32 Y = 0; Y < Pixels.Y; ++Y)
	{
		const double V = (Y + 0.5) / Pixels.Y;
		for (int32 X = 0; X < Pixels.X; ++X)
		{
			const double U = (X + 0.5) / Pixels.X;
			const double GX = T[0] * U + T[2] * V + T[4];
			const double GY = T[1] * U + T[3] * V + T[5];
			const double Position = bRadial ? FMath::Sqrt(FMath::Square(GX - 0.5) + FMath::Square(GY - 0.5)) / 0.5 : GX;
			Out.Pixels[Y * Pixels.X + X] = ToColor(StopColor(Stops, FMath::Clamp(Position, 0.0, 1.0)));
		}
	}

	FString Json;
	const TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer = TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Json);
	FJsonSerializer::Serialize(Paint.ToSharedRef(), Writer);
	Out.Key = TEXT("G_") + Hash(FString::Printf(TEXT("%s|%dx%d"), *Json, Pixels.X, Pixels.Y)).Left(12);
	return true;
}

void FFigmaBridgeProcedural::RenderShadow(FVector2D Size, const FVector4& Radii, float Radius, float Spread, const FColor& Color,
	FFigmaBridgePixels& Out, float& OutMargin)
{
	// Figma's blur radius is about twice the Gaussian's standard deviation.
	const double Sigma = FMath::Max(0.5, Radius * 0.5);
	OutMargin = static_cast<float>(FMath::Max(0.0, Spread) + Sigma * 3.0);
	const FVector2D Full(Size.X + 2.0 * OutMargin, Size.Y + 2.0 * OutMargin);

	const FIntPoint Pixels = PictureSize(Full);
	const FVector2D Half(FMath::Max(0.0, Size.X * 0.5 + Spread), FMath::Max(0.0, Size.Y * 0.5 + Spread));
	const FVector4 Grown(
		FMath::Max(0.0, Radii.X + Spread), FMath::Max(0.0, Radii.Y + Spread),
		FMath::Max(0.0, Radii.Z + Spread), FMath::Max(0.0, Radii.W + Spread));

	Out.Width = Pixels.X;
	Out.Height = Pixels.Y;
	Out.Pixels.SetNumUninitialized(Pixels.X * Pixels.Y);
	for (int32 Y = 0; Y < Pixels.Y; ++Y)
	{
		const double PY = ((Y + 0.5) / Pixels.Y - 0.5) * Full.Y;
		for (int32 X = 0; X < Pixels.X; ++X)
		{
			const double PX = ((X + 0.5) / Pixels.X - 0.5) * Full.X;
			// A blurred edge falls off like the Gaussian's cumulative distribution.
			const double Distance = RoundedBoxDistance(FVector2D(PX, PY), Half, Grown);
			const double Coverage = 0.5 * Erfc(Distance / (Sigma * UE_SQRT_2));
			FColor Pixel = Color;
			Pixel.A = static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(Color.A * Coverage), 0, 255));
			Out.Pixels[Y * Pixels.X + X] = Pixel;
		}
	}

	Out.Key = TEXT("S_") + Hash(FString::Printf(TEXT("%.2fx%.2f|%.2f,%.2f,%.2f,%.2f|%.2f|%.2f|%s|%dx%d"),
		Size.X, Size.Y, Radii.X, Radii.Y, Radii.Z, Radii.W, Radius, Spread, *Color.ToHex(), Pixels.X, Pixels.Y)).Left(12);
}
