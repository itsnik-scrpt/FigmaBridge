using UnrealBuildTool;

public class FigmaBridgeEditor : ModuleRules
{
	public FigmaBridgeEditor(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine",
			"FigmaBridge",
			"HTTP",
			"InputCore",
			"Json",
			"Slate",
			"SlateCore",
			"UMG",
			"UnrealEd",
			"WorkspaceMenuStructure"
		});
	}
}
