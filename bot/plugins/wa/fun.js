import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";

export default [
  cmd({
    on: "category",
    category: "fun",
    category_symbol: "🎊",
    commands_symbol: "🎀",
    category_desc: "Commands can be used for fun.",
  }),

  cmd(
    {
      name: "couple",
      react: "👩🏻‍❤️‍👨🏻",
      category: "fun",
      desc: "Find couples in groups",
      rule: 5,
      exp: 50,
      usage: "member",
    },
    async (AnyaBotV3, msg, { gc_metadata }) => {
      const participants = gc_metadata.participants;
      
      if (participants.length <= 3) {
        return {
          executed: false,
          metadata: await msg.reply("*❎ More than 3 members needed*"),
        };
      }
      
      const member1 = func.pickRandom(participants.map((v) => v.id));
      const member2 = func.pickRandom(participants.filter((v) => v.id !== member1).map((v) => v.id));
      
      return {
        executed: true,
        metadata: await msg.reply(
          `*Ehh, something's SUS~~👀❤️*\n\n\`\`\`@${member1.split("@")[0]}\n- - - 👩🏼‍❤️‍👨🏼 - - -\n@${member2.split("@")[0]}\`\`\``,
          { mentions: [member1, member2] }
        ),
      };
    }
  ),

  cmd(
    {
      name: "fact",
      react: "🤓",
      category: "fun",
      desc: "Find carrrzyy facts.",
      exp: 50,
    },
    async (AnyaBotV3, msg) => {
      try {
        const res = await fetch("https://nekos.life/api/v2/fact");
        const data = await res.json();

        return {
          executed: true,
          metadata: await msg.reply(`\`\`\`🚀 Fun Facts 🚀\`\`\`\n\n➠ *${data.fact}*\n\n_*Reply with a number below:*_\n\`1️⃣\` Next Fact\n\n> _qa3#30_`),
        };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.reply("❌ *Failed to fetch a fact.*"),
        };
      }
    }
  )
];
