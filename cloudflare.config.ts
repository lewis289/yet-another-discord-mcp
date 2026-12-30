import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "yet-another-discord-mcp",
		compatibilityDate: "2026-06-01",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "src/index.ts",
		env: {
			DISCORD_GUILD_ID: bindings.text("1587585823316906146"),
			DEFAULT_CHANNEL_ID: bindings.text("1587585824361414698"),
		},
	},
});
