import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import { disneyLogo, disneyLogo2 } from "#services/canvas/index.js";

export default [
  cmd({
    on: "category",
    category: "design",
    category_symbol: "🌠",
    commands_symbol: "✴️",
    category_desc:
      "This category includes the commands used for generating various logos.",
  }),

  cmd(
    {
      name: "disneylogo",
      react: "🌠",
      category: "design",
      usage: "text",
      exp: 30,
      desc: "Generate Walt Disney's Logo Using Texts",
    },
    async (AnyaBotV3, msg, { args }) => {
      const text = msg.quoted
        ? msg.quoted.text
          ? msg.quoted.text
          : args[0]
            ? args.join(" ")
            : null
        : args[0]
          ? args.join(" ")
          : null;
      if (!text)
        return {
          executed: false,
          metadata: await msg.reply("Nope! Text is required!", { style: "monospace" }),
        };
      const image = await disneyLogo({ text });
      return {
        executed: true,
        metadata: await msg.reply({ image, caption: `> ${Cg.BOT_NAME}` }),
      };
    },
  ),

  cmd(
    {
      name: "disneylogo2",
      react: "🌠",
      category: "design",
      usage: "text1|text2",
      exp: 30,
      desc: "Generate Disney+ hotstar Logo Using two texts",
    },
    async (AnyaBotV3, msg, { args }) => {
      const text = msg.quoted
        ? msg.quoted.text
          ? msg.quoted.text
          : args[0]
            ? args.join(" ")
            : null
        : args[0]
          ? args.join(" ")
          : null;
      if (!text || !text.includes("|"))
        return {
          executed: false,
          metadata: await msg.reply(
            'Enter two words seprated by "|"\nLike : text1|text2',
            { style: "monospace" },
          ),
        };
      const [text1, text2] = text.split("|");
      if (!text1 || !text2)
        return {
          executed: false,
          metadata: await msg.reply(`${text1 ? "Text2" : "Text1"} is not entered!`, {
            style: "monospace",
          }),
        };
      const image = await disneyLogo2({ text1, text2 });
      return {
        executed: true,
        metadata: await msg.reply({ image, caption: `> ${Cg.BOT_NAME}` }),
      };
    },
  ),
];
