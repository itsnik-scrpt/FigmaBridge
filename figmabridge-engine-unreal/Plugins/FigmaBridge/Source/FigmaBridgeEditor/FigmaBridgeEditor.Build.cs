using UnrealBuildTool;

public class FigmaBridgeEditor : ModuleRules
{
	public FigmaBridgeEditor(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"AssetRegistry",
			"BlueprintGraph",
			"Core",
			"CoreUObject",
			"DeveloperSettings",
			"Engine",
			"FigmaBridge",
			"HTTP",
			"InputCore",
			"Json",
			"Slate",
			"SlateCore",
			"UMG",
			"UMGEditor",
			"UnrealEd",
			"WorkspaceMenuStructure"
		});
	}
}
