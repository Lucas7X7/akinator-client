import { describe, it, expect } from "vitest";
import { AkinatorClient, AkinatorError, Languages, Themes, Answers } from "./index.js";
import { ANSWER_LABELS, AVAILABLE_THEMES } from "./storage.js";

describe("AkinatorClient", () => {
  describe("constructor", () => {
    it("should create with default options", () => {
      const client = new AkinatorClient();
      expect(client.language).toBe(Languages.Portuguese);
      expect(client.theme).toBe(Themes.Character);
      expect(client.childMode).toBe(false);
    });

    it("should create with custom options", () => {
      const client = new AkinatorClient({
        language: Languages.English,
        theme: Themes.Animals,
        childMode: true,
        proxy: "http://proxy:8080",
        retries: 5,
      });
      expect(client.language).toBe(Languages.English);
      expect(client.theme).toBe(Themes.Animals);
      expect(client.childMode).toBe(true);
    });

    it("should accept string language code", () => {
      const client = new AkinatorClient({ language: "en" as Languages });
      expect(client.language).toBe("en");
    });
  });

  describe("answers", () => {
    it("should return English labels for English", () => {
      const client = new AkinatorClient({ language: Languages.English });
      expect(client.answers).toEqual(["Yes", "No", "Don't know", "Probably yes", "Probably no"]);
    });

    it("should return Portuguese labels for Portuguese", () => {
      const client = new AkinatorClient({ language: Languages.Portuguese });
      expect(client.answers).toEqual(["Sim", "Não", "Não sei", "Provavelmente sim", "Provavelmente não"]);
    });

    it("should return French labels for French", () => {
      const client = new AkinatorClient({ language: Languages.French });
      expect(client.answers).toEqual(["Oui", "Non", "Je ne sais pas", "Probablement oui", "Probablement non"]);
    });

    it("should return Japanese labels for Japanese", () => {
      const client = new AkinatorClient({ language: Languages.Japanese });
      expect(client.answers).toEqual(["はい", "いいえ", "わからない", "たぶんはい", "たぶんいいえ"]);
    });

    it("should reject an unknown language in the constructor", () => {
      expect(() => new AkinatorClient({ language: "xx" as Languages })).toThrow(AkinatorError);
      try {
        new AkinatorClient({ language: "xx" });
      } catch (err) {
        expect((err as AkinatorError).code).toBe("INVALID_OPTIONS");
      }
    });
  });

  describe("state", () => {
    it("should not be started initially", () => {
      const client = new AkinatorClient();
      expect(client.started).toBe(false);
      expect(client.won).toBe(false);
      expect(client.ko).toBe(false);
    });

    it("should have empty question initially", () => {
      const client = new AkinatorClient();
      expect(client.question).toBe("");
      expect(client.step).toBe(0);
      expect(client.progression).toBe(0);
    });
  });

  describe("validation", () => {
    it("should throw if answer called before start", async () => {
      const client = new AkinatorClient();
      await expect(client.answer(Answers.Yes)).rejects.toThrow("Game not started");
    });

    it("should throw if back called before start", async () => {
      const client = new AkinatorClient();
      await expect(client.back()).rejects.toThrow("Game not started");
    });

    it("should throw if continue called before start", async () => {
      const client = new AkinatorClient();
      await expect(client.continue()).rejects.toThrow("Game not started");
    });

    it("should throw if submitWin called before start", async () => {
      const client = new AkinatorClient();
      await expect(client.submitWin()).rejects.toThrow("Game not started");
    });

    it("should throw for unavailable theme", async () => {
      const client = new AkinatorClient({
        language: Languages.Korean,
        theme: Themes.Animals,
      });
      await expect(client.start()).rejects.toThrow("not available");
    });
  });
});

describe("AVAILABLE_THEMES", () => {
  it("should have all languages", () => {
    const languages = Object.values(Languages);
    for (const lang of languages) {
      expect(AVAILABLE_THEMES[lang]).toBeDefined();
    }
  });

  it("should have Character theme for all languages", () => {
    for (const lang of Object.values(Languages)) {
      expect(AVAILABLE_THEMES[lang]).toContain(Themes.Character);
    }
  });
});

describe("ANSWER_LABELS", () => {
  it("should have labels for all languages", () => {
    for (const lang of Object.values(Languages)) {
      expect(ANSWER_LABELS[lang]).toBeDefined();
      expect(ANSWER_LABELS[lang]).toHaveLength(5);
    }
  });
});

describe("session persistence", () => {
  it("should serialize to JSON", () => {
    const client = new AkinatorClient({
      language: Languages.English,
      theme: Themes.Animals,
      childMode: true,
    });
    const data = client.toJSON();
    expect(data.language).toBe(Languages.English);
    expect(data.theme).toBe(Themes.Animals);
    expect(data.childMode).toBe(true);
    expect(data.started).toBe(false);
  });

  it("should restore from JSON", () => {
    const original = new AkinatorClient({
      language: Languages.French,
      theme: Themes.Character,
    });
    const data = original.toJSON();
    data.started = true;
    data.question = "Test question";
    data.step = 5;
    data.progression = 42.5;

    const restored = AkinatorClient.fromJSON(data);
    expect(restored.language).toBe(Languages.French);
    expect(restored.theme).toBe(Themes.Character);
    expect(restored.started).toBe(true);
    expect(restored.question).toBe("Test question");
    expect(restored.step).toBe(5);
    expect(restored.progression).toBe(42.5);
  });

  it("should roundtrip through JSON", () => {
    const client = new AkinatorClient({
      language: Languages.Japanese,
      theme: Themes.Animals,
      childMode: true,
    });
    const data = client.toJSON();
    const restored = AkinatorClient.fromJSON(data);
    // The URL is derived from the language on restore, so a client that
    // was never started (url: "") gains its canonical regional URL.
    expect(restored.toJSON()).toEqual({ ...data, url: "https://jp.akinator.com" });
  });
});
