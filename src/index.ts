import {
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  GuildMember,
  Message,
  MessageCreateOptions,
  MessagePayload,
  PermissionFlagsBits,
  User,
} from "discord.js";
import { createCanvas, loadImage, registerFont, Image } from "canvas";
import fs from "node:fs";
import path from "node:path";

const FONT_REGULAR = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
const FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
if (fs.existsSync(FONT_REGULAR)) {
  registerFont(FONT_REGULAR, { family: "Card", weight: "normal" });
}
if (fs.existsSync(FONT_BOLD)) {
  registerFont(FONT_BOLD, { family: "Card", weight: "bold" });
}

const CARD_BG_PATH = path.resolve(process.cwd(), "assets/card-bg.png");
let cardBgPromise: Promise<Image> | null = null;
function getCardBg(): Promise<Image> {
  if (!fs.existsSync(CARD_BG_PATH)) {
    return Promise.reject(new Error(`Card background not found at ${CARD_BG_PATH}`));
  }
  if (!cardBgPromise) cardBgPromise = loadImage(CARD_BG_PATH);
  return cardBgPromise;
}

const TOKEN = process.env.DISCORD_BOT_TOKEN;
if (!TOKEN) {
  console.error("Missing DISCORD_BOT_TOKEN environment variable.");
  process.exit(1);
}

const DATA_FILE = path.resolve(process.cwd(), "xp.json");

type HistoryEntry = { type: string; xp: number; date: string };
type UserStats = {
  xp: number;
  missions: number;
  history: HistoryEntry[];
  level: number;
  playerID: number;
  joined: string;
};
type DataShape = Record<string, UserStats>;

let data: DataShape = {};
if (fs.existsSync(DATA_FILE)) {
  try {
    data = JSON.parse(fs.readFileSync(DATA_FILE, "utf-8")) as DataShape;
  } catch (err) {
    console.error("Failed to parse xp.json, starting fresh:", err);
    data = {};
  }
}

function save(): void {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function initUser(id: string): void {
  if (!data[id]) {
    data[id] = {
      xp: 0,
      missions: 0,
      history: [],
      level: 0,
      playerID: Math.floor(1000 + Math.random() * 9000),
      joined: new Date().toISOString(),
    };
    return;
  }
  const u = data[id];
  if (!Array.isArray(u.history)) u.history = [];
  if (typeof u.level !== "number") u.level = getLevel(u.xp);
  if (typeof u.playerID !== "number") {
    u.playerID = Math.floor(1000 + Math.random() * 9000);
  }
  if (typeof u.joined !== "string") {
    u.joined = u.history.length > 0 ? u.history[0].date : new Date().toISOString();
  }
}

function getServerRank(userId: string): number | null {
  const sorted = Object.entries(data).sort((a, b) => b[1].xp - a[1].xp);
  const idx = sorted.findIndex(([id]) => id === userId);
  return idx === -1 ? null : idx + 1;
}

function formatJoined(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yy = d.getUTCFullYear();
  return `${dd}/${mm}/${yy}`;
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function getLevel(xp: number): number {
  return Math.floor(xp / 500);
}

function getTitle(level: number): string {
  if (level >= 20) return "Legend";
  if (level >= 10) return "Veteran";
  if (level >= 5) return "Operator";
  return "Rookie";
}

async function send(
  message: Message,
  payload: string | MessagePayload | MessageCreateOptions
): Promise<void> {
  const channel = message.channel;
  if (!("send" in channel)) return;
  await channel.send(payload as never);
}

function parseUserId(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const mention = trimmed.match(/^<@!?(\d+)>$/);
  if (mention) return mention[1];
  if (/^\d{17,20}$/.test(trimmed)) return trimmed;
  return null;
}

const ROLE_REWARDS: { level: number; roleName: string }[] = [
  { level: 5, roleName: "Operator" },
  { level: 10, roleName: "Veteran" },
  { level: 20, roleName: "Legend" },
];

async function updateRoles(member: GuildMember, level: number): Promise<void> {
  for (const r of ROLE_REWARDS) {
    const role = member.guild.roles.cache.find((x) => x.name === r.roleName);
    if (!role) continue;
    if (level >= r.level && !member.roles.cache.has(role.id)) {
      try {
        await member.roles.add(role);
      } catch (err) {
        console.error(`Failed to assign role ${r.roleName}:`, err);
      }
    }
  }
}

async function levelUpNotify(message: Message, user: User, newLevel: number): Promise<void> {
  const embed = new EmbedBuilder()
    .setColor(0x00ff99)
    .setTitle("LEVEL UP!")
    .setDescription(`${user} reached a new level!`)
    .addFields(
      { name: "New Level", value: `${newLevel}`, inline: true },
      { name: "Rank", value: getTitle(newLevel), inline: true }
    )
    .setThumbnail(user.displayAvatarURL())
    .setFooter({ text: "Keep grinding" });
  await send(message, { content: `${user}`, embeds: [embed] });
}

async function awardXP(message: Message, targetUser: User, amount: number, type: string): Promise<void> {
  initUser(targetUser.id);
  const oldLevel = getLevel(data[targetUser.id].xp);
  data[targetUser.id].xp += amount;
  data[targetUser.id].missions += 1;
  data[targetUser.id].history.push({ type, xp: amount, date: new Date().toISOString() });
  const newLevel = getLevel(data[targetUser.id].xp);
  data[targetUser.id].level = newLevel;
  save();

  if (message.guild) {
    const member =
      message.guild.members.cache.get(targetUser.id) ??
      (await message.guild.members.fetch(targetUser.id).catch(() => null));
    if (member) await updateRoles(member, newLevel);
  }
  if (newLevel > oldLevel) await levelUpNotify(message, targetUser, newLevel);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
});

client.once("clientReady", () => {
  console.log(`Logged in as ${client.user?.tag}`);
});

async function handleMission(message: Message): Promise<void> {
  const args = message.content.slice("!mission".length).trim().split("|");
  if (args.length < 3) {
    await message.reply("Usage: `!mission <heist|mission|side> | @user1, @user2 | <success|fail>`");
    return;
  }
  const type = args[0].trim().toLowerCase();
  const playerTokens = args[1].split(",");
  const result = args[2].trim().toLowerCase();
  const playerIds: string[] = [];
  for (const token of playerTokens) {
    const id = parseUserId(token);
    if (id) playerIds.push(id);
  }
  if (playerIds.length === 0) {
    await message.reply("No valid players found. Mention users or paste their IDs.");
    return;
  }
  let baseXP = 50;
  if (type === "heist") baseXP = 100;
  if (type === "side") baseXP = 25;
  if (result === "fail") baseXP = -20;
  for (const id of playerIds) {
    const u = message.mentions.users.get(id) ?? (await client.users.fetch(id).catch(() => null));
    if (!u) continue;
    await awardXP(message, u, baseXP, `mission:${type}:${result}`);
  }
  const sign = baseXP >= 0 ? "+" : "";
  await send(message, `Mission logged. ${playerIds.length} player(s) received ${sign}${baseXP} XP.`);
}

async function handleGiveXP(message: Message): Promise<void> {
  if (!message.member?.permissions.has(PermissionFlagsBits.Administrator)) {
    await message.reply("No permission.");
    return;
  }
  const user = message.mentions.users.first();
  const args = message.content.split(/\s+/);
  const amount = parseInt(args[2], 10);
  if (!user || isNaN(amount)) {
    await message.reply("Usage: `!givexp @user <amount>`");
    return;
  }
  await awardXP(message, user, amount, "admin-givexp");
  await send(message, `+${amount} XP to ${user.username}`);
}

async function handleResetXP(message: Message): Promise<void> {
  if (!message.member?.permissions.has(PermissionFlagsBits.Administrator)) {
    await message.reply("No permission.");
    return;
  }
  const user = message.mentions.users.first();
  const args = message.content.split(/\s+/);
  const confirm = args[2]?.toLowerCase();
  if (!user) {
    await message.reply("Usage: `!resetxp @user confirm`");
    return;
  }
  if (confirm !== "confirm") {
    await message.reply(
      `This will wipe ${user.username}'s XP, missions, and history (Player ID kept). ` +
        `To proceed, run: \`!resetxp @${user.username} confirm\``
    );
    return;
  }
  initUser(user.id);
  const { playerID, joined } = data[user.id];
  data[user.id] = {
    xp: 0,
    missions: 0,
    history: [{ type: "admin-reset", xp: 0, date: new Date().toISOString() }],
    level: 0,
    playerID,
    joined,
  };
  save();
  await send(message, `Reset ${user.username}'s XP. Player ID #${playerID} preserved.`);
}

async function handleStats(message: Message): Promise<void> {
  const entries = Object.entries(data);
  if (entries.length === 0) {
    await message.reply("No data yet. Log a mission first.");
    return;
  }
  let totalXP = 0;
  let totalMissions = 0;
  for (const [, u] of entries) {
    totalXP += u.xp;
    totalMissions += u.missions;
  }
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const weeklyXP = new Map<string, number>();
  for (const [id, u] of entries) {
    let sum = 0;
    for (const h of u.history) {
      const t = Date.parse(h.date);
      if (!Number.isNaN(t) && t >= weekAgo) sum += h.xp;
    }
    if (sum !== 0) weeklyXP.set(id, sum);
  }
  let topWeekly = "No activity this week";
  if (weeklyXP.size > 0) {
    const [topId, topAmount] = [...weeklyXP.entries()].sort((a, b) => b[1] - a[1])[0];
    const sign = topAmount >= 0 ? "+" : "";
    topWeekly = `<@${topId}> (${sign}${topAmount} XP)`;
  }
  const embed = new EmbedBuilder()
    .setColor(0x2ecc71)
    .setTitle("Server Stats")
    .addFields(
      { name: "Tracked Players", value: `${entries.length}`, inline: true },
      { name: "Total XP Awarded", value: `${totalXP}`, inline: true },
      { name: "Total Missions", value: `${totalMissions}`, inline: true },
      { name: "Most Active (7d)", value: topWeekly, inline: false }
    )
    .setFooter({ text: "RP XP System" });
  await send(message, { embeds: [embed] });
}

async function handleHistory(message: Message): Promise<void> {
  const target = message.mentions.users.first() ?? message.author;
  const isAdmin = message.member?.permissions.has(PermissionFlagsBits.Administrator) ?? false;
  if (target.id !== message.author.id && !isAdmin) {
    await message.reply("You can only view your own history (admins can view anyone's).");
    return;
  }
  initUser(target.id);
  const u = data[target.id];
  const recent = u.history.slice(-10).reverse();
  if (recent.length === 0) {
    await message.reply(`${target.username} has no XP history yet.`);
    return;
  }
  const lines = recent.map((entry) => {
    const when = new Date(entry.date).toISOString().replace("T", " ").slice(0, 16);
    const sign = entry.xp >= 0 ? "+" : "";
    return `\`${when}\`  ${sign}${entry.xp} XP  —  ${entry.type}`;
  });
  const embed = new EmbedBuilder()
    .setColor(0x9b59b6)
    .setTitle(`XP History — ${target.username}`)
    .setThumbnail(target.displayAvatarURL())
    .setDescription(lines.join("\n"))
    .setFooter({ text: `Last ${recent.length} of ${u.history.length} entries` });
  await send(message, { embeds: [embed] });
}

async function handleProfile(message: Message): Promise<void> {
  const user = message.mentions.users.first() ?? message.author;
  initUser(user.id);
  const u = data[user.id];
  const level = getLevel(u.xp);
  const title = getTitle(level);
  const progress = ((u.xp % 500) + 500) % 500;
  const percent = Math.floor((progress / 500) * 100);
  const embed = new EmbedBuilder()
    .setColor(0x00ccff)
    .setTitle("Player Profile")
    .setThumbnail(user.displayAvatarURL())
    .addFields(
      { name: "Player ID", value: `#${u.playerID}`, inline: true },
      { name: "User", value: user.username, inline: true },
      { name: "XP", value: `${u.xp}`, inline: true },
      { name: "Level", value: `${level}`, inline: true },
      { name: "Title", value: title, inline: true },
      { name: "Missions", value: `${u.missions}`, inline: true },
      { name: "Progress", value: `${percent}%`, inline: true }
    )
    .setFooter({ text: "RP XP System" });
  await send(message, { embeds: [embed] });
}

async function handleRank(message: Message): Promise<void> {
  const user = data[message.author.id];
  if (!user) {
    await message.reply("No data yet. Complete a mission first.");
    return;
  }
  const level = getLevel(user.xp);
  const title = getTitle(level);
  await send(
    message,
    `PROFILE\nUser: ${message.author.username}\nXP: ${user.xp}\nLevel: ${level} (${title})\nMissions: ${user.missions}`
  );
}

async function handleLeaderboard(message: Message): Promise<void> {
  const sorted = Object.entries(data).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
  const desc =
    sorted
      .map(([id, stats], i) => {
        const level = getLevel(stats.xp);
        return `**#${i + 1}** <@${id}> — ${stats.xp} XP | Lv ${level}`;
      })
      .join("\n") || "No players yet";
  const embed = new EmbedBuilder()
    .setColor(0xffd700)
    .setTitle("Leaderboard")
    .setDescription(desc)
    .setFooter({ text: "Top 10 Players" });
  await send(message, { embeds: [embed] });
}

async function generateCard(user: User, u: UserStats): Promise<Buffer> {
  const bg = await getCardBg();
  const canvas = createCanvas(bg.width, bg.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bg, 0, 0, bg.width, bg.height);

  const level = getLevel(u.xp);
  const title = getTitle(level).toUpperCase();
  const progress = ((u.xp % 500) + 500) % 500;
  const percent = Math.floor((progress / 500) * 100);
  const rank = getServerRank(user.id);

  const avX = 395, avY = 365, avR = 145;
  try {
    const avatar = await loadImage(user.displayAvatarURL({ extension: "png", size: 512 }));
    ctx.save();
    ctx.beginPath();
    ctx.arc(avX, avY, avR, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(avatar, avX - avR, avY - avR, avR * 2, avR * 2);
    ctx.restore();
  } catch (err) {
    console.error("Failed to load avatar:", err);
  }

  drawCardOverlay(ctx, {
    username: user.username,
    playerID: u.playerID,
    xp: u.xp,
    missions: u.missions,
    joined: u.joined,
    level,
    title,
    progress,
    percent,
    rank,
  });

  return canvas.toBuffer("image/png");
}

type CardOverlayData = {
  username: string;
  playerID: number;
  xp: number;
  missions: number;
  joined: string;
  level: number;
  title: string;
  progress: number;
  percent: number;
  rank: number | null;
};

function drawCardOverlay(ctx: import("canvas").CanvasRenderingContext2D, d: CardOverlayData): void {
  const COVER_PANEL = "#161630";
  const COVER_LEFT = "#1a1838";
  const COVER_HEX = "#1d1837";
  const COVER_VETERAN = "#1a1530";
  const WHITE = "#ffffff";
  const GOLD = "#f6c84a";
  const PURPLE = "#b97cff";
  const DIM = "#c8c8d6";
  const BAR_BG = "#2a1d4a";
  const BAR_FILL = "#a36cff";

  function fillRect(x: number, y: number, w: number, h: number, color: string) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }
  function drawText(
    text: string, x: number, y: number, size: number, color: string,
    weight: "normal" | "bold" = "bold",
    align: "left" | "right" | "center" | "start" | "end" = "left"
  ) {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px Card`;
    ctx.textAlign = align;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(text, x, y);
  }

  fillRect(530, 380, 380, 230, COVER_LEFT);
  fillRect(1070, 280, 175, 220, COVER_HEX);
  fillRect(1010, 510, 250, 70, COVER_VETERAN);
  fillRect(195, 605, 1060, 275, COVER_PANEL);

  drawText("PLAYER PROFILE", 720, 425, 24, PURPLE, "bold", "center");
  drawText(d.username, 720, 490, 56, WHITE, "bold", "center");
  fillRect(610, 525, 220, 55, "#0f0a25");
  drawText(`PLAYER ID: #${d.playerID}`, 720, 562, 24, WHITE, "bold", "center");

  drawText("LEVEL", 1157, 360, 28, GOLD, "bold", "center");
  drawText(`${d.level}`, 1157, 460, 80, GOLD, "bold", "center");

  drawText(d.title, 1135, 555, 30, PURPLE, "bold", "center");

  const labelY = 645, valueY = 698;
  drawText("TOTAL XP", 290, labelY, 22, DIM, "bold");
  drawText("MISSIONS", 470, labelY, 22, DIM, "bold");
  drawText("RANK", 645, labelY, 22, DIM, "bold");
  drawText("JOINED", 810, labelY, 22, DIM, "bold");

  const xpStr = formatNumber(d.xp);
  drawText(xpStr, 290, valueY, 40, WHITE, "bold");
  const xpW = ctx.measureText(xpStr).width;
  drawText("XP", 290 + xpW + 8, valueY, 22, GOLD, "bold");
  drawText(`${d.missions}`, 510, valueY, 40, WHITE, "bold", "center");
  drawText(d.rank ? `#${d.rank}` : "—", 670, valueY, 40, WHITE, "bold", "center");
  drawText(formatJoined(d.joined), 810, valueY, 30, WHITE, "bold");

  drawText(`LEVEL ${d.level}`, 220, 770, 22, DIM, "bold");
  drawText("LEVEL PROGRESS", 720, 770, 22, PURPLE, "bold", "center");
  drawText(`LEVEL ${d.level + 1}`, 1230, 770, 22, DIM, "bold", "right");

  const barX = 220, barY = 790, barW = 1010, barH = 38;
  fillRect(barX, barY, barW, barH, BAR_BG);
  fillRect(barX, barY, Math.max(4, (d.progress / 500) * barW), barH, BAR_FILL);

  drawText(`${d.progress} / 500 XP`, 720, 870, 26, WHITE, "bold", "center");
  drawText(`${d.percent}%`, 1230, 870, 26, PURPLE, "bold", "right");
}

async function handleCard(message: Message): Promise<void> {
  const user = message.mentions.users.first() ?? message.author;
  initUser(user.id);
  const u = data[user.id];
  try {
    const img = await generateCard(user, u);
    await send(message, { files: [{ attachment: img, name: "profile.png" }] });
  } catch (err) {
    console.error("Failed to generate card:", err);
    await message.reply("Could not generate profile card. The card background image may be missing.");
  }
}

client.on("messageCreate", async (message) => {
  if (message.author.bot) return;
  try {
    if (message.content.startsWith("!mission")) await handleMission(message);
    else if (message.content.startsWith("!givexp")) await handleGiveXP(message);
    else if (message.content.startsWith("!resetxp")) await handleResetXP(message);
    else if (message.content.startsWith("!history")) await handleHistory(message);
    else if (message.content === "!stats") await handleStats(message);
    else if (message.content.startsWith("!profile")) await handleProfile(message);
    else if (message.content.startsWith("!card")) await handleCard(message);
    else if (message.content === "!rank") await handleRank(message);
    else if (message.content === "!leaderboard" || message.content === "!topxp")
      await handleLeaderboard(message);
  } catch (err) {
    console.error("Error handling message:", err);
  }
});

client.login(process.env.DISCORD_BOT_TOKEN);
