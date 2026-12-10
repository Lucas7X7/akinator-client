const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { AkinatorClient, Languages, Themes, Answers } = require("../dist/cjs");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

const ANSWERS = [Answers.Yes, Answers.No, Answers.IDontKnow, Answers.Probably, Answers.ProbablyNot];
const GAME_TTL_MS = 10 * 60 * 1000;

// One game per user. Entries expire after inactivity so the map
// does not grow forever on a long-running bot.
const games = new Map();

function setGame(userId, aki) {
  games.set(userId, { aki, expiresAt: Date.now() + GAME_TTL_MS });
}

function getGame(userId) {
  const entry = games.get(userId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    games.delete(userId);
    return null;
  }
  entry.expiresAt = Date.now() + GAME_TTL_MS;
  return entry.aki;
}

function questionEmbed(aki, result) {
  return new EmbedBuilder()
    .setTitle("Akinator")
    .setDescription(result.question)
    .setColor(0x9b59b6)
    .setFooter({ text: `${result.progression.toFixed(1)}% confidence` });
}

function guessEmbed(aki) {
  const win = aki.winResult;
  const embed = new EmbedBuilder()
    .setTitle("Akinator guessed!")
    .setDescription(`**${win.name}**\n${win.description}`)
    .setColor(0x2ecc71);
  if (win.pictureUrl) embed.setImage(win.pictureUrl);
  return embed;
}

function answerComponents(aki) {
  const row = new ActionRowBuilder();
  // Labels come from the client, so they match the game language.
  aki.answers.forEach((label, i) => {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`aki_${i}`)
        .setLabel(label)
        .setStyle(ButtonStyle.Secondary)
    );
  });
  const backRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("aki_back")
      .setLabel("↩️ Back")
      .setStyle(ButtonStyle.Primary)
  );
  return [row, backRow];
}

function guessComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("aki_correct").setLabel("Correct!").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("aki_continue").setLabel("Wrong, continue").setStyle(ButtonStyle.Danger)
    ),
  ];
}

client.on("ready", () => {
  console.log(`Logged in as ${client.user.tag}`);
});

client.on("messageCreate", async (message) => {
  if (message.author.bot) return;
  if (!message.content.startsWith("!aki")) return;

  const args = message.content.slice(4).trim().split(" ");
  if (args[0] !== "start") return;

  const lang = args[1] || "en";
  const themeName = args[2] || "character";
  const themeMap = { character: Themes.Character, animals: Themes.Animals, objects: Themes.Objects };
  const theme = themeMap[themeName.toLowerCase()] || Themes.Character;

  const aki = new AkinatorClient({ language: lang, theme, childMode: false });

  try {
    const result = await aki.start();
    setGame(message.author.id, aki);
    await message.reply({ embeds: [questionEmbed(aki, result)], components: answerComponents(aki) });
  } catch (err) {
    await message.reply(`Error: ${err.message}`);
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isButton()) return;
  if (!interaction.customId.startsWith("aki_")) return;

  const aki = getGame(interaction.user.id);
  if (!aki) {
    await interaction.reply({ content: "No active game. Use `!aki start`", ephemeral: true });
    return;
  }

  const action = interaction.customId.slice("aki_".length);

  try {
    // Acknowledge within Discord's 3s window BEFORE any network call,
    // then edit the original message once the game state is ready.
    await interaction.deferUpdate();

    if (action === "correct") {
      await aki.submitWin();
      games.delete(interaction.user.id);
      await interaction.editReply({ content: "Akinator confirmed the win!", embeds: [], components: [] });
      return;
    }

    let result;
    if (action === "continue") {
      try {
        result = await aki.continue();
      } catch {
        // e.g. /exclude challenged from this network — start over
        // instead of leaving the player at a dead proposal.
        result = await aki.start();
      }
    } else if (action === "back") {
      result = await aki.back();
    } else {
      const answerIndex = Number(action);
      if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= ANSWERS.length) return;
      result = await aki.answer(ANSWERS[answerIndex]);
    }

    if (aki.won) {
      await interaction.editReply({ embeds: [guessEmbed(aki)], components: guessComponents() });
      return;
    }

    if (aki.ko) {
      games.delete(interaction.user.id);
      await interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setTitle("Akinator gave up!")
            .setDescription("You won! Akinator couldn't guess your character.")
            .setColor(0xe74c3c),
        ],
        components: [],
      });
      return;
    }

    await interaction.editReply({ embeds: [questionEmbed(aki, result)], components: answerComponents(aki) });
  } catch (err) {
    await interaction
      .followUp({ content: `Error: ${err.message}`, ephemeral: true })
      .catch(() => {});
  }
});

client.login("YOUR_BOT_TOKEN");
