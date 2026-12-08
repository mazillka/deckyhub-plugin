// The name Decky Loader knows a plugin by. A repo the user added has no detect names, so installAction() falls
// back to its "owner/name"; Decky needs the plugin's own name from its plugin.json. Pure (the lookup is passed
// in), so it's unit-tested (tests/deckyName.test.ts); install.ts's deckyNameOf gives it manifestName.
export const deckyName = async (repo: string, name: string, lookup: (repo: string) => Promise<string | null>) =>
  name === repo ? ((await lookup(repo)) ?? repo) : name;
