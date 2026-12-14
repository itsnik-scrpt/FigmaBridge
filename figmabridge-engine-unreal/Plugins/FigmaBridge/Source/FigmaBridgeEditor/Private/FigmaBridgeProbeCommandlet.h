#pragma once

#include "CoreMinimal.h"
#include "Commandlets/Commandlet.h"
#include "FigmaBridgeProbeCommandlet.generated.h"

/**
 * Headless check of the Unreal receiver, without opening the editor UI:
 *
 *   UnrealEditor-Cmd.exe <project>.uproject -run=FigmaBridgeProbe
 *       [-Host=127.0.0.1] [-Port=4300] [-Seconds=10]
 *       [-Fixtures=<repo>/fixtures/patch] [-NoConnect] [-Import]
 *       [-Document=<file.json>]
 *
 * -Document uses a document saved to disk instead of the daemon's (images
 * still come from the daemon).
 *
 * -Import also saves the received design into the project, as the
 * "Import to project" button does, and checks the Widget Blueprint compiles.
 *
 * With -Fixtures it applies every shared JSON Patch fixture and compares the
 * result with the expected document. Unless -NoConnect is given it then
 * connects to the daemon, completes the handshake and reports the document
 * it receives. Exits with 0 only if everything it was asked to do passed.
 */
UCLASS()
class UFigmaBridgeProbeCommandlet : public UCommandlet
{
	GENERATED_BODY()

public:
	virtual int32 Main(const FString& Params) override;
};
