import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { disneyLogo, disneyLogo2 } from "#services/canvas/index.js";
import { code, esc, replyImage, textFromQuotedOrArgs } from "#tg/utils.js";

const caption = `<blockquote>${esc(Cg.BOT_NAME)}</blockquote>`;

export default [
  cmd(
    {
      name: "disneylogo",
      react: "🌠",
      category: "design",
      platform: "TG",
      usage: "text",
      exp: 30,
      desc: "Generate Walt Disney's Logo Using Texts",
    },
    async (_bot, msg, { args }) => {
      const text = textFromQuotedOrArgs(msg, args);
      if (!text) return { executed: false, metadata: await msg.html(code("Nope! Text is required!")) };
      const image = await disneyLogo({ text });
      return { executed: true, metadata: await replyImage(msg, image, caption) };
    },
  ),

  cmd(
    {
      name: "disneylogo2",
      react: "🌠",
      category: "design",
      platform: "TG",
      usage: "text1|text2",
      exp: 30,
      desc: "Generate Disney+ hotstar Logo Using two texts",
    },
    async (_bot, msg, { args }) => {
      const text = textFromQuotedOrArgs(msg, args);
      if (!text || !text.includes("|")) {
        return { executed: false, metadata: await msg.html(code('Enter two words seprated by "|"\nLike : text1|text2')) };
      }
      const [text1, text2] = text.split("|");
      if (!text1?.trim() || !text2?.trim()) {
        return { executed: false, metadata: await msg.html(code(`${text1?.trim() ? "Text2" : "Text1"} is not entered!`)) };
      }
      const image = await disneyLogo2({ text1, text2 });
      return { executed: true, metadata: await replyImage(msg, image, caption) };
    },
  ),
];
