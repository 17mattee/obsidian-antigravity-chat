import { Notice, Plugin } from "obsidian";

export default class AntigravityChatPlugin extends Plugin {
	async onload() {
		this.addRibbonIcon("bot", "Antigravity Chat", () => {
			new Notice("Plugin Antigravity caricato correttamente!");
		});
	}
}
