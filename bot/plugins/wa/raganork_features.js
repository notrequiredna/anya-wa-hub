import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import ffmpeg from "fluent-ffmpeg";
import sharp from "sharp";
import Cg from "../../config.js";
import { cmd } from "#core/plugins.js";
import func from "#core/utilities.js";
import { TEMP_DIR } from "#core/paths.js";
import {
  downloadYoutubeAudioSmart,
  fetchThumbnailBuffer,
  searchYoutubeFast,
} from "#services/downloader/levanter_yt.js";
import { makeStickerV2 } from "#services/sticker.js";

/* ─────────────────────────── TEMP & FFMPEG HELPERS ─────────────────────────── */
function makeTempPath(ext) {
  return path.join(TEMP_DIR, `raganork_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.${ext}`);
}

async function withTempFiles(extIn, extOut, inputBuf, fn) {
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const inPath = makeTempPath(extIn);
  const outPath = makeTempPath(extOut);
  try {
    await fs.writeFile(inPath, inputBuf);
    await fn(inPath, outPath);
    return await fs.readFile(outPath);
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

function runFfmpegToFile(commandBuilder, outPath) {
  return new Promise((resolve, reject) => {
    commandBuilder
      .on("end", () => resolve(outPath))
      .on("error", (err) => reject(err))
      .save(outPath);
  });
}

function parseTimeSec(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(":").map((x) => x.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => p === "" || Number.isNaN(Number(p)))) {
    return null;
  }
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
}

function extFromType(type, fallback = "bin") {
  if (type === "image") return "jpg";
  if (type === "video") return "mp4";
  if (type === "audio") return "mp3";
  if (type === "sticker") return "webp";
  return fallback;
}

/* ─────────────────────────── FANCY TEXT ENGINE (33 STYLES) ─────────────────────────── */
const FANCY_STYLES = [
  { name: "Thai-Like", map: { a:"ค",b:"๖",c:"¢",d:"໓",e:"ē",f:"f",g:"ງ",h:"h",i:"i",j:"ว",k:"k",l:"l",m:"๓",n:"ຖ",o:"໐",p:"p",q:"๑",r:"r",s:"Ş",t:"t",u:"น",v:"ง",w:"ຟ",x:"x",y:"ฯ",z:"ຊ" } },
  { name: "Curvy", map: { a:"ą",b:"ც",c:"ƈ",d:"ɖ",e:"ɛ",f:"ʄ",g:"ɠ",h:"ɧ",i:"ı",j:"ʝ",k:"ƙ",l:"Ɩ",m:"ɱ",n:"ŋ",o:"ơ",p:"℘",q:"զ",r:"ཞ",s:"ʂ",t:"ɬ",u:"ų",v:"۷",w:"ῳ",x:"ҳ",y:"ყ",z:"ʑ" } },
  { name: "Manga", map: { a:"ﾑ",b:"乃",c:"ᄃ",d:"り",e:"乇",f:"ｷ",g:"ム",h:"ん",i:"ﾉ",j:"ﾌ",k:"ズ",l:"ﾚ",m:"ﾶ",n:"刀",o:"の",p:"ｱ",q:"ゐ",r:"尺",s:"丂",t:"ｲ",u:"ひ",v:"√",w:"W",x:"ﾒ",y:"ﾘ",z:"乙" } },
  { name: "Kanji", map: { a:"卂",b:"乃",c:"匚",d:"ᗪ",e:"乇",f:"千",g:"Ꮆ",h:"卄",i:"丨",j:"ﾌ",k:"Ҝ",l:"ㄥ",m:"爪",n:"几",o:"ㄖ",p:"卩",q:"Ɋ",r:"尺",s:"丂",t:"ㄒ",u:"ㄩ",v:"ᐯ",w:"山",x:"乂",y:"ㄚ",z:"乙" } },
  { name: "Squared", map: { a:"🄰",b:"🄱",c:"🄲",d:"🄳",e:"🄴",f:"🄵",g:"🄶",h:"🄷",i:"🄸",j:"🄹",k:"🄺",l:"🄻",m:"🄼",n:"🄽",o:"🄾",p:"🄿",q:"🅀",r:"🅁",s:"🅂",t:"🅃",u:"🅄",v:"🅅",w:"🅆",x:"🅇",y:"🅈",z:"🅉" } },
  { name: "Cherokee", map: { a:"Ꮧ",b:"Ᏸ",c:"ፈ",d:"Ꮄ",e:"Ꮛ",f:"Ꭶ",g:"Ꮆ",h:"Ꮒ",i:"Ꭵ",j:"Ꮰ",k:"Ꮶ",l:"Ꮭ",m:"Ꮇ",n:"Ꮑ",o:"Ꭷ",p:"Ꭾ",q:"Ꭴ",r:"Ꮢ",s:"Ꮥ",t:"Ꮦ",u:"Ꮼ",v:"Ꮙ",w:"Ꮗ",x:"ጀ",y:"Ꭹ",z:"ፚ" } },
  { name: "Smooth", map: { a:"ᗩ",b:"ᗷ",c:"ᑕ",d:"ᗪ",e:"E",f:"ᖴ",g:"G",h:"ᕼ",i:"I",j:"ᒍ",k:"K",l:"ᒪ",m:"ᗰ",n:"ᑎ",o:"O",p:"ᑭ",q:"ᑫ",r:"ᖇ",s:"ᔕ",t:"T",u:"ᑌ",v:"ᐯ",w:"ᗯ",x:"᙭",y:"Y",z:"ᘔ" } },
  { name: "Fairy", map: { a:"ǟ",b:"ɮ",c:"ƈ",d:"ɖ",e:"ɛ",f:"ʄ",g:"ɢ",h:"ɦ",i:"ɨ",j:"ʝ",k:"ӄ",l:"ʟ",m:"ʍ",n:"ռ",o:"օ",p:"ք",q:"զ",r:"ʀ",s:"ֆ",t:"ȶ",u:"ʊ",v:"ʋ",w:"ա",x:"Ӽ",y:"ʏ",z:"ʐ" } },
  { name: "Monospace", map: { 0:"𝟶",1:"𝟷",2:"𝟸",3:"𝟹",4:"𝟺",5:"𝟻",6:"𝟼",7:"𝟽",8:"𝟾",9:"𝟿",a:"𝚊",b:"𝚋",c:"𝚌",d:"𝚍",e:"𝚎",f:"𝚏",g:"𝚐",h:"𝚑",i:"𝚒",j:"𝚓",k:"𝚔",l:"𝚕",m:"𝚖",n:"𝚗",o:"𝚘",p:"𝚙",q:"𝚚",r:"𝚛",s:"𝚜",t:"𝚝",u:"𝚞",v:"𝚟",w:"𝚠",x:"𝚡",y:"𝚢",z:"𝚣",A:"𝙰",B:"𝙱",C:"𝙲",D:"𝙳",E:"𝙴",F:"𝙵",G:"𝙶",H:"𝙷",I:"𝙸",J:"𝙹",K:"𝙺",L:"𝙻",M:"𝙼",N:"𝙽",O:"𝙾",P:"𝙿",Q:"𝚀",R:"𝚁",S:"𝚂",T:"𝚃",U:"𝚄",V:"𝚅",W:"𝚆",X:"𝚇",Y:"𝚈",Z:"𝚉" } },
  { name: "Sans Bold Italic", map: { a:"𝙖",b:"𝙗",c:"𝙘",d:"𝙙",e:"𝙚",f:"𝙛",g:"𝙜",h:"𝙝",i:"𝙞",j:"𝙟",k:"𝙠",l:"𝙡",m:"𝙢",n:"𝙣",o:"𝙤",p:"𝙥",q:"𝙦",r:"𝙧",s:"𝙨",t:"𝙩",u:"𝙪",v:"𝙫",w:"𝙬",x:"𝙭",y:"𝙮",z:"𝙯",A:"𝘼",B:"𝘽",C:"𝘾",D:"𝘿",E:"𝙀",F:"𝙁",G:"𝙂",H:"𝙃",I:"𝙄",J:"𝙅",K:"𝙆",L:"𝙇",M:"𝙈",N:"𝙉",O:"𝙊",P:"𝙋",Q:"𝙌",R:"𝙍",S:"𝙎",T:"𝙏",U:"𝙐",V:"𝙑",W:"𝙒",X:"𝙓",Y:"𝙔",Z:"𝙕" } },
  { name: "Serif Bold", map: { 0:"𝟎",1:"𝟏",2:"𝟐",3:"𝟑",4:"𝟒",5:"𝟓",6:"𝟔",7:"𝟕",8:"𝟖",9:"𝟗",a:"𝐚",b:"𝐛",c:"𝐜",d:"𝐝",e:"𝐞",f:"𝐟",g:"𝐠",h:"𝐡",i:"𝐢",j:"𝐣",k:"𝐤",l:"𝐥",m:"𝐦",n:"𝐧",o:"𝐨",p:"𝐩",q:"𝐪",r:"𝐫",s:"𝐬",t:"𝐭",u:"𝐮",v:"𝐯",w:"𝐰",x:"𝐱",y:"𝐲",z:"𝐳",A:"𝐀",B:"𝐁",C:"𝐂",D:"𝐃",E:"𝐄",F:"𝐅",G:"𝐆",H:"𝐇",I:"𝐈",J:"𝐉",K:"𝐊",L:"𝐋",M:"𝐌",N:"𝐍",O:"𝐎",P:"𝐏",Q:"𝐐",R:"𝐑",S:"𝐒",T:"𝐓",U:"𝐔",V:"𝐕",W:"𝐖",X:"𝐗",Y:"𝐘",Z:"𝐙" } },
  { name: "Sans Bold", map: { 0:"𝟬",1:"𝟭",2:"𝟮",3:"𝟯",4:"𝟰",5:"𝟱",6:"𝟲",7:"𝟳",8:"𝟴",9:"𝟵",a:"𝗮",b:"𝗯",c:"𝗰",d:"𝗱",e:"𝗲",f:"𝗳",g:"𝗴",h:"𝗵",i:"𝗶",j:"𝗷",k:"𝗸",l:"𝗹",m:"𝗺",n:"𝗻",o:"𝗼",p:"𝗽",q:"𝗾",r:"𝗿",s:"𝘀",t:"𝘁",u:"𝘂",v:"𝘃",w:"𝘄",x:"𝘅",y:"𝘆",z:"𝘇",A:"𝗔",B:"𝗕",C:"𝗖",D:"𝗗",E:"𝗘",F:"𝗙",G:"𝗚",H:"𝗛",I:"𝗜",J:"𝗝",K:"𝗞",L:"𝗟",M:"𝗠",N:"𝗡",O:"𝗢",P:"𝗣",Q:"𝗤",R:"𝗥",S:"𝗦",T:"𝗧",U:"𝗨",V:"𝗩",W:"𝗪",X:"𝗫",Y:"𝗬",Z:"𝗭" } },
  { name: "Sans Italic", map: { a:"𝘢",b:"𝘣",c:"𝘤",d:"𝘥",e:"𝘦",f:"𝘧",g:"𝘨",h:"𝘩",i:"𝘪",j:"𝘫",k:"𝘬",l:"𝘭",m:"𝘮",n:"𝘯",o:"𝘰",p:"𝘱",q:"𝘲",r:"𝘳",s:"𝘴",t:"𝘵",u:"𝘶",v:"𝘷",w:"𝘸",x:"𝘹",y:"𝘺",z:"𝘻",A:"𝘈",B:"𝘉",C:"𝘊",D:"𝘋",E:"𝘌",F:"𝘍",G:"𝘎",H:"𝘏",I:"𝘐",J:"𝘑",K:"𝘒",L:"𝘓",M:"𝘔",N:"𝘕",O:"𝘖",P:"𝘗",Q:"𝘘",R:"𝘙",S:"𝘚",T:"𝘛",U:"𝘜",V:"𝘝",W:"𝘞",X:"𝘟",Y:"𝘠",Z:"𝘡" } },
  { name: "Russian", map: { a:"α",b:"Ⴆ",c:"ƈ",d:"ԃ",e:"ҽ",f:"ϝ",g:"ɠ",h:"ԋ",i:"ι",j:"ʝ",k:"ƙ",l:"ʅ",m:"ɱ",n:"ɳ",o:"σ",p:"ρ",q:"ϙ",r:"ɾ",s:"ʂ",t:"ƚ",u:"υ",v:"ʋ",w:"ɯ",x:"x",y:"ყ",z:"ȥ" } },
  { name: "Currency", map: { a:"₳",b:"฿",c:"₵",d:"Đ",e:"Ɇ",f:"₣",g:"₲",h:"Ⱨ",i:"ł",j:"J",k:"₭",l:"Ⱡ",m:"₥",n:"₦",o:"Ø",p:"₱",q:"Q",r:"Ɽ",s:"₴",t:"₮",u:"Ʉ",v:"V",w:"₩",x:"Ӿ",y:"Ɏ",z:"Ⱬ" } },
  { name: "Symbol", map: { a:"å",b:"ß",c:"¢",d:"Ð",e:"ê",f:"£",g:"g",h:"h",i:"ï",j:"j",k:"k",l:"l",m:"m",n:"ñ",o:"ð",p:"þ",q:"q",r:"r",s:"§",t:"†",u:"µ",v:"v",w:"w",x:"x",y:"¥",z:"z" } },
  { name: "Greek", map: { a:"α",b:"в",c:"¢",d:"∂",e:"є",f:"ƒ",g:"g",h:"н",i:"ι",j:"נ",k:"к",l:"ℓ",m:"м",n:"η",o:"σ",p:"ρ",q:"q",r:"я",s:"ѕ",t:"т",u:"υ",v:"ν",w:"ω",x:"χ",y:"у",z:"z" } },
  { name: "Cyrillic", map: { 0:"⊘",1:"𝟙",2:"ϩ",3:"Ӡ",4:"५",5:"Ƽ",6:"Ϭ",7:"7",8:"𝟠",9:"९",a:"ą",b:"ҍ",c:"ç",d:"ժ",e:"ҽ",f:"ƒ",g:"ց",h:"հ",i:"ì",j:"ʝ",k:"ҟ",l:"Ӏ",m:"ʍ",n:"ղ",o:"օ",p:"ք",q:"զ",r:"ɾ",s:"ʂ",t:"է",u:"մ",v:"ѵ",w:"ա",x:"×",y:"վ",z:"Հ" } },
  { name: "Retro Caps", map: { a:"Λ",b:"B",c:"ᄃ",d:"D",e:"Σ",f:"F",g:"G",h:"Ή",i:"I",j:"J",k:"K",l:"ᄂ",m:"M",n:"П",o:"Ө",p:"P",q:"Q",r:"Я",s:"Ƨ",t:"Ƭ",u:"Ц",v:"V",w:"Щ",x:"X",y:"Y",z:"Z" } },
  { name: "Subscript", map: { 0:"₀",1:"₁",2:"₂",3:"₃",4:"₄",5:"₅",6:"₆",7:"₇",8:"₈",9:"₉",a:"ₐ",e:"ₑ",h:"ₕ",i:"ᵢ",j:"ⱼ",k:"ₖ",l:"ₗ",m:"ₘ",n:"ₙ",o:"ₒ",p:"ₚ",r:"ᵣ",s:"ₛ",t:"ₜ",u:"ᵤ",v:"ᵥ",x:"ₓ" } },
  { name: "Superscript", map: { 0:"⁰",1:"¹",2:"²",3:"³",4:"⁴",5:"⁵",6:"⁶",7:"⁷",8:"⁸",9:"⁹",a:"ᵃ",b:"ᵇ",c:"ᶜ",d:"ᵈ",e:"ᵉ",f:"ᶠ",g:"ᵍ",h:"ʰ",i:"ⁱ",j:"ʲ",k:"ᵏ",l:"ˡ",m:"ᵐ",n:"ⁿ",o:"ᵒ",p:"ᵖ",r:"ʳ",s:"ˢ",t:"ᵗ",u:"ᵘ",v:"ᵛ",w:"ʷ",x:"ˣ",y:"ʸ",z:"ᶻ" } },
  { name: "Double Struck", map: { 0:"𝟘",1:"𝟙",2:"𝟚",3:"𝟛",4:"𝟜",5:"𝟝",6:"𝟞",7:"𝟟",8:"𝟠",9:"𝟡",a:"𝕒",b:"𝕓",c:"𝕔",d:"𝕕",e:"𝕖",f:"𝕗",g:"𝕘",h:"𝕙",i:"𝕚",j:"𝕛",k:"𝕜",l:"𝕝",m:"𝕞",n:"𝕟",o:"𝕠",p:"𝕡",q:"𝕢",r:"𝕣",s:"𝕤",t:"𝕥",u:"𝕦",v:"𝕧",w:"𝕨",x:"𝕩",y:"𝕪",z:"𝕫",A:"𝔸",B:"𝔹",C:"ℂ",D:"𝔻",E:"𝔼",F:"𝔽",G:"𝔾",H:"ℍ",I:"𝕀",J:"𝕁",K:"𝕂",L:"𝕃",M:"𝕄",N:"ℕ",O:"𝕆",P:"ℙ",Q:"ℚ",R:"ℝ",S:"𝕊",T:"𝕋",U:"𝕌",V:"𝕍",W:"𝕎",X:"𝕏",Y:"𝕐",Z:"ℤ" } },
  { name: "Fraktur Bold", map: { a:"𝖆",b:"𝖇",c:"𝖈",d:"𝖉",e:"𝖊",f:"𝖋",g:"𝖌",h:"𝖍",i:"𝖎",j:"𝖏",k:"𝖐",l:"𝖑",m:"𝖒",n:"𝖓",o:"𝖔",p:"𝖕",q:"𝖖",r:"𝖗",s:"𝖘",t:"𝖙",u:"𝖚",v:"𝖛",w:"𝖜",x:"𝖝",y:"𝖞",z:"𝖟",A:"𝕬",B:"𝕭",C:"𝕮",D:"𝕯",E:"𝕰",F:"𝕱",G:"𝕲",H:"𝕳",I:"𝕴",J:"𝕵",K:"𝕶",L:"𝕷",M:"𝕸",N:"𝕹",O:"𝕺",P:"𝕻",Q:"𝕼",R:"𝕽",S:"𝕾",T:"𝕿",U:"𝖀",V:"𝖁",W:"𝖂",X:"𝖃",Y:"𝖄",Z:"𝖅" } },
  { name: "Filled Squares", map: { a:"🅰",b:"🅱",c:"🅲",d:"🅳",e:"🅴",f:"🅵",g:"🅶",h:"🅷",i:"🅸",j:"🅹",k:"🅺",l:"🅻",m:"🅼",n:"🅽",o:"🅾",p:"🅿",q:"🆀",r:"🆁",s:"🆂",t:"🆃",u:"🆄",v:"🆅",w:"🆆",x:"🆇",y:"🆈",z:"🆉" } },
  { name: "Script Bold", map: { a:"𝓪",b:"𝓫",c:"𝓬",d:"𝓭",e:"𝓮",f:"𝓯",g:"𝓰",h:"𝓱",i:"𝓲",j:"𝓳",k:"𝓴",l:"𝓵",m:"𝓶",n:"𝓷",o:"𝓸",p:"𝓹",q:"𝓺",r:"𝓻",s:"𝓼",t:"𝓽",u:"𝓾",v:"𝓿",w:"𝔀",x:"𝔁",y:"𝔂",z:"𝔃",A:"𝓐",B:"𝓑",C:"𝓒",D:"𝓓",E:"𝓔",F:"𝓕",G:"𝓖",H:"𝓗",I:"𝓘",J:"𝓙",K:"𝓚",L:"𝓛",M:"𝓜",N:"𝓝",O:"𝓞",P:"𝓟",Q:"𝓠",R:"𝓡",S:"𝓢",T:"𝓣",U:"𝓤",V:"𝓥",W:"𝓦",X:"𝓧",Y:"𝓨",Z:"𝓩" } },
  { name: "Fraktur", map: { a:"𝔞",b:"𝔟",c:"𝔠",d:"𝔡",e:"𝔢",f:"𝔣",g:"𝔤",h:"𝔥",i:"𝔦",j:"𝔧",k:"𝔨",l:"𝔩",m:"𝔪",n:"𝔫",o:"𝔬",p:"𝔭",q:"𝔮",r:"𝔯",s:"𝔰",t:"𝔱",u:"𝔲",v:"𝔳",w:"𝔴",x:"𝔵",y:"𝔶",z:"𝔷",A:"𝔄",B:"𝔅",C:"ℭ",D:"𝔇",E:"𝔈",F:"𝔉",G:"𝔊",H:"ℌ",I:"ℑ",J:"𝔍",K:"𝔎",L:"𝔏",M:"𝔐",N:"𝔑",O:"𝔒",P:"𝔓",Q:"𝔔",R:"ℜ",S:"𝔖",T:"𝔗",U:"𝔘",V:"𝔙",W:"𝔚",X:"𝔛",Y:"𝔜",Z:"ℨ" } },
  { name: "Small Caps", map: { a:"ᴀ",b:"ʙ",c:"ᴄ",d:"ᴅ",e:"ᴇ",f:"ғ",g:"ɢ",h:"ʜ",i:"ɪ",j:"ᴊ",k:"ᴋ",l:"ʟ",m:"ᴍ",n:"ɴ",o:"ᴏ",p:"ᴘ",q:"ǫ",r:"ʀ",s:"s",t:"ᴛ",u:"ᴜ",v:"ᴠ",w:"ᴡ",x:"x",y:"ʏ",z:"ᴢ" } },
  { name: "Serif Italic", map: { a:"𝒂",b:"𝒃",c:"𝒄",d:"𝒅",e:"𝒆",f:"𝒇",g:"𝒈",h:"𝒉",i:"𝒊",j:"𝒋",k:"𝒌",l:"𝒍",m:"𝒎",n:"𝒏",o:"𝒐",p:"𝒑",q:"𝒒",r:"𝒓",s:"𝒔",t:"𝒕",u:"𝒖",v:"𝒗",w:"𝒘",x:"𝒙",y:"𝒚",z:"𝒛",A:"𝐴",B:"𝐵",C:"𝐶",D:"𝐷",E:"𝐸",F:"𝐹",G:"𝐺",H:"𝐻",I:"𝐼",J:"𝐽",K:"𝐾",L:"𝐿",M:"𝑀",N:"𝑁",O:"𝑂",P:"𝑃",Q:"𝑄",R:"𝑅",S:"𝑆",T:"𝑇",U:"𝑈",V:"𝑉",W:"𝑊",X:"𝑋",Y:"𝑌",Z:"𝑍" } },
  { name: "Thai Script", map: { a:"ꪖ",b:"᥇",c:"ᥴ",d:"ᦔ",e:"ꫀ",f:"ᠻ",g:"ᧁ",h:"ꫝ",i:"ﺃ",j:"꠹",k:"ᛕ",l:"ꪶ",m:"ꪑ",n:"ꪀ",o:"ꪮ",p:"ᜣ",q:"ꪇ",r:"᥅",s:"ᦓ",t:"ꪻ",u:"ꪊ",v:"ꪜ",w:"᭙",x:"᥊",y:"ꪗ",z:"ɀ" } },
  { name: "Fullwidth", map: { 0:"０",1:"１",2:"２",3:"３",4:"４",5:"５",6:"６",7:"７",8:"８",9:"９",a:"ａ",b:"ｂ",c:"ｃ",d:"ｄ",e:"ｅ",f:"ｆ",g:"ｇ",h:"ｈ",i:"ｉ",j:"ｊ",k:"ｋ",l:"ｌ",m:"ｍ",n:"ｎ",o:"ｏ",p:"ｐ",q:"ｑ",r:"ｒ",s:"ｓ",t:"ｔ",u:"ｕ",v:"ｖ",w:"ｗ",x:"ｘ",y:"ｙ",z:"ｚ",A:"Ａ",B:"Ｂ",C:"Ｃ",D:"Ｄ",E:"Ｅ",F:"Ｆ",G:"Ｇ",H:"Ｈ",I:"Ｉ",J:"Ｊ",K:"Ｋ",L:"Ｌ",M:"Ｍ",N:"Ｎ",O:"Ｏ",P:"Ｐ",Q:"Ｑ",R:"Ｒ",S:"Ｓ",T:"Ｔ",U:"Ｕ",V:"Ｖ",W:"Ｗ",X:"Ｘ",Y:"Ｙ",Z:"Ｚ" } },
];

function applyFancy(styleIndex, text) {
  const style = FANCY_STYLES[styleIndex];
  if (!style) return text;
  return [...text]
    .map((ch) => style.map[ch] ?? style.map[ch.toLowerCase()] ?? ch)
    .join("");
}

/* ─────────────────────────── IN-MEMORY STATE (SONGLIST & AFK) ─────────────────────────── */
const songPickCache = new Map(); // msgId -> { results, expiresAt }
const afkStore = {
  active: false,
  reason: "Currently away.",
  since: 0,
  repliedToday: new Map(), // jid -> timestamp
};

async function deliverSelectedSong(AnyaBotV3, msg, item) {
  const targetUrl = `https://www.youtube.com/watch?v=${item.id}`;
  const statusMsg = await msg.reply(`⬇️ *Downloading:* ${item.title}`);
  try {
    const dlData = await downloadYoutubeAudioSmart(targetUrl, item);
    if (!dlData.success || !dlData.buffer?.length) {
      return await msg.edit(`❎ Download failed: ${dlData.error || "Unknown error"}`, { key: statusMsg?.key });
    }
    const title = dlData.title || item.title;
    const channel = dlData.channel || item.channel || Cg.BOT_NAME;
    const duration = dlData.duration || item.duration || "";
    const thumbBuf = await fetchThumbnailBuffer(dlData.thumbnail || item.thumbnail);
    const safeFileName = `${title.replace(/[^\w\s-]/g, "").trim().slice(0, 60) || "song"}.mp3`;
    const metaCaption = `🎵 *${title}*\n> ${channel}${duration ? ` • ${duration}` : ""} • ${Cg.BOT_NAME}`;
    if (thumbBuf) {
      await AnyaBotV3.sendMessage(
        msg.chat,
        { image: thumbBuf, caption: metaCaption },
        { quoted: msg },
      ).catch(() => {});
    }
    const sent = await AnyaBotV3.sendMessage(
      msg.chat,
      {
        audio: dlData.buffer,
        mimetype: "audio/mpeg",
        fileName: safeFileName,
        ptt: false,
      },
      { quoted: msg },
    );
    await msg.edit(`✅ *Now Playing:* ${title}`, { key: statusMsg?.key }).catch(() => {});
    return sent;
  } catch (err) {
    return await msg.edit(`❎ Error: ${err?.message || err}`, { key: statusMsg?.key });
  }
}

export default [
  /* ─────────────────────────── RAGANORK YOUTUBE SONG PICKER ─────────────────────────── */
  cmd(
    {
      name: "songlist",
      alias: ["ytpick"],
      react: "🎶",
      category: "downloader",
      exp: 35,
      usage: "<song name> [--pick 1..5]",
      desc: "Search YouTube and reply with a number (1-5) to pick & download.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      let pickIdx = null;
      const cleanArgs = [];
      for (let i = 0; i < args.length; i++) {
        if (/^--?pick$/i.test(args[i]) && /^\d+$/.test(args[i + 1] || "")) {
          pickIdx = Number(args[i + 1]);
          i++;
        } else {
          cleanArgs.push(args[i]);
        }
      }
      const query = cleanArgs.join(" ").trim();
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`🎶 Provide a search term!\n> Example: \`${prefix + command} Starboy\``),
        };
      }

      const waiting = await msg.reply(`🔍 *Searching YouTube:* ${query}...`);
      try {
        const results = await searchYoutubeFast(query, 5);
        if (!results || results.length === 0) {
          return {
            executed: false,
            metadata: await msg.edit("❌ No matching songs found on YouTube.", { key: waiting?.key }),
          };
        }
        const top5 = results.slice(0, 5);
        if (pickIdx && pickIdx >= 1 && pickIdx <= top5.length) {
          await msg.edit(`🎵 Picking #${pickIdx}: *${top5[pickIdx - 1].title}*`, { key: waiting?.key }).catch(() => {});
          const sent = await deliverSelectedSong(AnyaBotV3, msg, top5[pickIdx - 1]);
          return { executed: true, metadata: sent };
        }

        const lines = top5.map((v, idx) => {
          const dur = v.duration || v.timestamp || "—";
          return `*${idx + 1}.* ${v.title}\n   └ _${dur}_`;
        });
        const cardText = [
          `╭━━━〔 *${Cg.BOT_NAME} • SONG PICKER* 〕━━━╮`,
          ...lines,
          `╰━━━━━━━━━━━━━━━━━━━━━╯`,
          `> _Reply to this message with \`1\`-\`${top5.length}\` to download._`,
        ].join("\n");

        const sent = await msg.edit(cardText, { key: waiting?.key });
        const pickerId = sent?.key?.id || waiting?.key?.id;
        if (pickerId) {
          songPickCache.set(pickerId, { results: top5, expiresAt: Date.now() + 5 * 60 * 1000 });
          if (songPickCache.size > 50) {
            const now = Date.now();
            for (const [k, v] of songPickCache.entries()) {
              if (v.expiresAt < now) songPickCache.delete(k);
            }
          }
        }
        return { executed: true, metadata: sent };
      } catch (err) {
        return {
          executed: false,
          metadata: await msg.edit(`❎ Error: ${err?.message || err}`, { key: waiting?.key }),
        };
      }
    },
  ),

  /* ─────────────────────────── AUDIO / VIDEO FX (RAGANORK) ─────────────────────────── */
  cmd(
    {
      name: "bass",
      alias: ["bassboost"],
      react: "🔊",
      category: "convert",
      exp: 25,
      usage: "[gain 1-50] (reply to audio)",
      desc: "Boost bass on a replied audio track or voice note.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const quoted = msg.quoted;
      if (!quoted || !/audio|video/.test(quoted.type || "")) {
        return { executed: false, metadata: await msg.reply("🔊 Reply to an audio or voice note!") };
      }
      const gain = Math.min(50, Math.max(1, Number.parseInt(args[0], 10) || 20));
      const wait = await msg.reply(`🎚️ Boosting bass (*+${gain} dB*)...`);
      try {
        const buf = await quoted.download();
        const outBuf = await withTempFiles(extFromType(quoted.type, "mp3"), "mp3", buf, (inF, outF) =>
          runFfmpegToFile(ffmpeg(inF).noVideo().audioFilters(`bass=g=${gain}`), outF),
        );
        const sent = await AnyaBotV3.sendMessage(msg.chat, { audio: outBuf, mimetype: "audio/mpeg", ptt: false }, { quoted: msg });
        await msg.edit(`✅ Bass boost (*+${gain} dB*) applied.`, { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Bass boost failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "slow",
      alias: ["slowmo"],
      react: "🐢",
      category: "convert",
      exp: 25,
      desc: "Slow down a replied audio or video clip.",
    },
    async (AnyaBotV3, msg) => {
      const quoted = msg.quoted;
      if (!quoted || !/audio|video/.test(quoted.type || "")) {
        return { executed: false, metadata: await msg.reply("🐢 Reply to an audio or video!") };
      }
      const isVid = quoted.type === "video";
      const wait = await msg.reply("🐢 Applying slow motion...");
      try {
        const buf = await quoted.download();
        const outBuf = await withTempFiles(extFromType(quoted.type), isVid ? "mp4" : "mp3", buf, (inF, outF) => {
          const f = ffmpeg(inF);
          if (isVid) {
            f.videoFilters("setpts=2.0*PTS").audioFilters("atempo=0.5");
          } else {
            f.noVideo().audioFilters("atempo=0.65");
          }
          return runFfmpegToFile(f, outF);
        });
        const payload = isVid
          ? { video: outBuf, caption: `🐢 *Slow Motion* • ${Cg.BOT_NAME}` }
          : { audio: outBuf, mimetype: "audio/mpeg", ptt: false };
        const sent = await AnyaBotV3.sendMessage(msg.chat, payload, { quoted: msg });
        await msg.edit("✅ Slow motion applied.", { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Slow motion failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "fast",
      alias: ["speedup"],
      react: "⚡",
      category: "convert",
      exp: 25,
      desc: "Speed up (2x) a replied audio or video clip.",
    },
    async (AnyaBotV3, msg) => {
      const quoted = msg.quoted;
      if (!quoted || !/audio|video/.test(quoted.type || "")) {
        return { executed: false, metadata: await msg.reply("⚡ Reply to an audio or video!") };
      }
      const isVid = quoted.type === "video";
      const wait = await msg.reply("⚡ Applying 2x speedup...");
      try {
        const buf = await quoted.download();
        const outBuf = await withTempFiles(extFromType(quoted.type), isVid ? "mp4" : "mp3", buf, (inF, outF) => {
          const f = ffmpeg(inF);
          if (isVid) {
            f.videoFilters("setpts=0.5*PTS").audioFilters("atempo=2.0");
          } else {
            f.noVideo().audioFilters("atempo=1.75");
          }
          return runFfmpegToFile(f, outF);
        });
        const payload = isVid
          ? { video: outBuf, caption: `⚡ *2x Speedup* • ${Cg.BOT_NAME}` }
          : { audio: outBuf, mimetype: "audio/mpeg", ptt: false };
        const sent = await AnyaBotV3.sendMessage(msg.chat, payload, { quoted: msg });
        await msg.edit("✅ Speedup applied.", { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Speedup failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "black",
      alias: ["audiovid"],
      react: "⬛",
      category: "convert",
      exp: 30,
      desc: "Convert a replied audio into a pure black minimalist MP4 video.",
    },
    async (AnyaBotV3, msg) => {
      const quoted = msg.quoted;
      if (!quoted || quoted.type !== "audio") {
        return { executed: false, metadata: await msg.reply("⬛ Reply to an audio message!") };
      }
      const wait = await msg.reply("⬛ Rendering minimalist black video...");
      try {
        const buf = await quoted.download();
        const outBuf = await withTempFiles("mp3", "mp4", buf, (inF, outF) =>
          runFfmpegToFile(
            ffmpeg()
              .input("color=c=black:s=720x720:r=10")
              .inputFormat("lavfi")
              .input(inF)
              .outputOptions(["-shortest", "-c:v libx264", "-tune stillimage", "-c:a aac", "-pix_fmt yuv420p"]),
            outF,
          ),
        );
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { video: outBuf, caption: `⬛ *Audio Video* • ${Cg.BOT_NAME}` },
          { quoted: msg },
        );
        await msg.edit("✅ Rendered black audio video.", { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Render failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "trim",
      alias: ["cutmedia"],
      react: "✂️",
      category: "convert",
      exp: 25,
      usage: "<start> <end> (e.g. 0:05 0:25)",
      desc: "Trim a replied audio or video clip between start and end timestamps.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const quoted = msg.quoted;
      if (!quoted || !/audio|video/.test(quoted.type || "")) {
        return { executed: false, metadata: await msg.reply("✂️ Reply to an audio or video!") };
      }
      const s = parseTimeSec(args[0]);
      const e = parseTimeSec(args[1]);
      if (s === null || e === null || e <= s) {
        return {
          executed: false,
          metadata: await msg.reply(`✂️ Invalid timestamps!\n> Example: \`${prefix + command} 0:05 0:25\` or \`${prefix + command} 10 30\``),
        };
      }
      const isVid = quoted.type === "video";
      const dur = e - s;
      const wait = await msg.reply(`✂️ Trimming clip (*${s}s → ${e}s*)...`);
      try {
        const buf = await quoted.download();
        const outBuf = await withTempFiles(extFromType(quoted.type), isVid ? "mp4" : "mp3", buf, (inF, outF) => {
          const f = ffmpeg(inF).seekInput(s).outputOptions(["-t", String(dur)]);
          if (isVid) f.videoCodec("copy").audioCodec("copy");
          else f.noVideo();
          return runFfmpegToFile(f, outF);
        });
        const payload = isVid
          ? { video: outBuf, caption: `✂️ *Trimmed (${s}s-${e}s)* • ${Cg.BOT_NAME}` }
          : { audio: outBuf, mimetype: "audio/mpeg", ptt: false };
        const sent = await AnyaBotV3.sendMessage(msg.chat, payload, { quoted: msg });
        await msg.edit("✅ Trim complete.", { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Trim failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "gif",
      alias: ["togif"],
      react: "🎞️",
      category: "convert",
      exp: 20,
      desc: "Send a replied video as an inline looping WhatsApp GIF.",
    },
    async (AnyaBotV3, msg) => {
      const quoted = msg.quoted;
      if (!quoted || quoted.type !== "video") {
        return { executed: false, metadata: await msg.reply("🎞️ Reply to a video to send as GIF!") };
      }
      try {
        const buf = await quoted.download();
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { video: buf, gifPlayback: true, caption: `🎞️ *GIF* • ${Cg.BOT_NAME}` },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ GIF conversion failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "rotate",
      alias: ["rotvid"],
      react: "🔄",
      category: "convert",
      exp: 25,
      usage: "<left|right|180>",
      desc: "Rotate a replied image or video by 90° left, 90° right, or 180°.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const quoted = msg.quoted;
      if (!quoted || !/image|video/.test(quoted.type || "")) {
        return { executed: false, metadata: await msg.reply("🔄 Reply to an image or video!") };
      }
      const dir = String(args[0] || "right").toLowerCase();
      const angleDeg = dir === "left" || dir === "270" ? 270 : dir === "180" ? 180 : 90;
      const wait = await msg.reply(`🔄 Rotating ${angleDeg}°...`);
      try {
        const buf = await quoted.download();
        if (quoted.type === "image") {
          const outImg = await sharp(buf).rotate(angleDeg).jpeg({ quality: 92 }).toBuffer();
          const sent = await AnyaBotV3.sendMessage(msg.chat, { image: outImg, caption: `🔄 *Rotated ${angleDeg}°*` }, { quoted: msg });
          await msg.edit("✅ Image rotated.", { key: wait?.key }).catch(() => {});
          return { executed: true, metadata: sent };
        }
        const vf = angleDeg === 270 ? "transpose=2" : angleDeg === 180 ? "transpose=1,transpose=1" : "transpose=1";
        const outVid = await withTempFiles("mp4", "mp4", buf, (inF, outF) =>
          runFfmpegToFile(ffmpeg(inF).videoFilters(vf).audioCodec("copy"), outF),
        );
        const sent = await AnyaBotV3.sendMessage(msg.chat, { video: outVid, caption: `🔄 *Rotated ${angleDeg}°*` }, { quoted: msg });
        await msg.edit("✅ Video rotated.", { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Rotate failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "flip",
      alias: ["mirror"],
      react: "🪞",
      category: "convert",
      exp: 20,
      usage: "[h|v]",
      desc: "Flip/mirror a replied image or video horizontally (h) or vertically (v).",
    },
    async (AnyaBotV3, msg, { args }) => {
      const quoted = msg.quoted;
      if (!quoted || !/image|video/.test(quoted.type || "")) {
        return { executed: false, metadata: await msg.reply("🪞 Reply to an image or video!") };
      }
      const vertical = /^v/i.test(args[0] || "");
      const wait = await msg.reply(`🪞 Mirroring ${vertical ? "vertically" : "horizontally"}...`);
      try {
        const buf = await quoted.download();
        if (quoted.type === "image") {
          const pipeline = vertical ? sharp(buf).flip() : sharp(buf).flop();
          const outImg = await pipeline.jpeg({ quality: 92 }).toBuffer();
          const sent = await AnyaBotV3.sendMessage(msg.chat, { image: outImg, caption: `🪞 *Mirrored*` }, { quoted: msg });
          await msg.edit("✅ Mirrored image.", { key: wait?.key }).catch(() => {});
          return { executed: true, metadata: sent };
        }
        const outVid = await withTempFiles("mp4", "mp4", buf, (inF, outF) =>
          runFfmpegToFile(ffmpeg(inF).videoFilters(vertical ? "vflip" : "hflip").audioCodec("copy"), outF),
        );
        const sent = await AnyaBotV3.sendMessage(msg.chat, { video: outVid, caption: `🪞 *Mirrored*` }, { quoted: msg });
        await msg.edit("✅ Mirrored video.", { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Mirror failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "square",
      alias: ["sq"],
      react: "🔲",
      category: "convert",
      exp: 20,
      desc: "Fit a replied image into a 1:1 minimalist black square canvas.",
    },
    async (AnyaBotV3, msg) => {
      const quoted = msg.quoted || msg;
      if (quoted.type !== "image") {
        return { executed: false, metadata: await msg.reply("🔲 Reply to or send an image!") };
      }
      try {
        const buf = await quoted.download();
        const meta = await sharp(buf).metadata();
        const side = Math.max(meta.width || 1024, meta.height || 1024, 512);
        const outImg = await sharp(buf)
          .resize(side, side, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 1 } })
          .jpeg({ quality: 92 })
          .toBuffer();
        const sent = await AnyaBotV3.sendMessage(msg.chat, { image: outImg, caption: `🔲 *1:1 Square* • ${Cg.BOT_NAME}` }, { quoted: msg });
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Square failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "resize",
      alias: ["resizemedia"],
      react: "📐",
      category: "convert",
      exp: 20,
      usage: "<width> <height> (e.g. 512 512)",
      desc: "Resize a replied image to exact pixel dimensions.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const quoted = msg.quoted || msg;
      if (quoted.type !== "image") {
        return { executed: false, metadata: await msg.reply("📐 Reply to an image!") };
      }
      const joined = args.join(" ").trim();
      const parts = joined.split(/[\sxX,]+/).filter(Boolean).map((n) => Number.parseInt(n, 10));
      const w = parts[0];
      const h = parts[1] || w;
      if (!w || !h || w < 16 || h < 16 || w > 4096 || h > 4096) {
        return {
          executed: false,
          metadata: await msg.reply(`📐 Specify valid dimensions (16–4096 px).\n> Example: \`${prefix + command} 1024 1024\``),
        };
      }
      try {
        const buf = await quoted.download();
        const outImg = await sharp(buf).resize(w, h, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
        const sent = await AnyaBotV3.sendMessage(msg.chat, { image: outImg, caption: `📐 *Resized to ${w}×${h}*` }, { quoted: msg });
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Resize failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "doc",
      alias: ["todoc"],
      react: "📄",
      category: "convert",
      exp: 15,
      usage: "[filename] (reply to media)",
      desc: "Convert a replied image, video, audio, or sticker into a downloadable document.",
    },
    async (AnyaBotV3, msg, { args }) => {
      const quoted = msg.quoted;
      if (!quoted || !/image|video|audio|sticker/.test(quoted.type || "")) {
        return { executed: false, metadata: await msg.reply("📄 Reply to an image, video, audio, or sticker!") };
      }
      try {
        const buf = await quoted.download();
        const ext = extFromType(quoted.type);
        const mimeMap = {
          image: "image/jpeg",
          video: "video/mp4",
          audio: "audio/mpeg",
          sticker: "image/webp",
        };
        const rawName = args.join(" ").trim() || `anyen_${Date.now()}`;
        const fileName = rawName.includes(".") ? rawName : `${rawName}.${ext}`;
        const sent = await AnyaBotV3.sendMessage(
          msg.chat,
          { document: buf, mimetype: mimeMap[quoted.type] || "application/octet-stream", fileName },
          { quoted: msg },
        );
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Document conversion failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "circle",
      alias: ["roundsticker"],
      react: "⭕",
      category: "sticker",
      exp: 30,
      desc: "Crop a replied image into a circular sticker.",
    },
    async (AnyaBotV3, msg) => {
      const quoted = msg.quoted || msg;
      if (quoted.type !== "image") {
        return { executed: false, metadata: await msg.reply("⭕ Reply to or send an image!") };
      }
      try {
        const buf = await quoted.download();
        const maskSvg = Buffer.from(
          `<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg"><circle cx="256" cy="256" r="256" fill="#fff"/></svg>`,
        );
        const circlePng = await sharp(buf)
          .resize(512, 512, { fit: "cover" })
          .ensureAlpha()
          .composite([{ input: maskSvg, blend: "dest-in" }])
          .png()
          .toBuffer();

        const stickerBuf = await makeStickerV2(circlePng, {
          packname: Cg.STICKER_PACK_NAME || Cg.BOT_NAME,
          author: Cg.STICKER_AUTHOR_NAME || Cg.BOT_NAME,
          resizeMode: "full",
          quality: 80,
        }).catch(async () => sharp(circlePng).webp({ quality: 90 }).toBuffer());

        const sent = await AnyaBotV3.sendMessage(msg.chat, { sticker: stickerBuf }, { quoted: msg });
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Circle sticker failed: ${err?.message || err}`) };
      }
    },
  ),

  /* ─────────────────────────── RAGANORK UTILITIES & EXCLUSIVE TOOLS ─────────────────────────── */
  cmd(
    {
      name: "fancy",
      alias: ["font"],
      react: "✍️",
      category: "tools",
      exp: 10,
      usage: "[style# 1-30] <text>",
      desc: "Transform text into 30 Unicode fancy font styles (or preview all styles).",
    },
    async (_AnyaBotV3, msg, { args, prefix, command }) => {
      const quotedText = msg.quoted?.text || "";
      if (!args.length && !quotedText) {
        return {
          executed: false,
          metadata: await msg.reply(`✍️ Provide text!\n> Preview all: \`${prefix + command} ANYEN\`\n> Pick one: \`${prefix + command} 22 ANYEN\``),
        };
      }
      const maybeNum = Number.parseInt(args[0], 10);
      if (!Number.isNaN(maybeNum) && maybeNum >= 1 && maybeNum <= FANCY_STYLES.length && (args.length > 1 || quotedText)) {
        const txt = args.slice(1).join(" ").trim() || quotedText;
        return { executed: true, metadata: await msg.reply(applyFancy(maybeNum - 1, txt)) };
      }
      const txt = args.join(" ").trim() || quotedText;
      const lines = FANCY_STYLES.map((st, idx) => `*${idx + 1}.* ${applyFancy(idx, txt)}`);
      return {
        executed: true,
        metadata: await msg.reply(`✍️ *${Cg.BOT_NAME} • FANCY FONTS*\n\n${lines.join("\n")}\n\n> _Use \`${prefix + command} <number> <text>\` to get one style._`),
      };
    },
  ),

  cmd(
    {
      name: "onwa",
      alias: ["checkwa"],
      react: "📱",
      category: "tools",
      exp: 15,
      usage: "<country+number>",
      desc: "Check whether a phone number is registered on WhatsApp.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const digits = args.join("").replace(/[^0-9]/g, "");
      if (digits.length < 6) {
        return {
          executed: false,
          metadata: await msg.reply(`📱 Provide a full phone number with country code!\n> Example: \`${prefix + command} 919876543210\``),
        };
      }
      try {
        const res = await AnyaBotV3.onWhatsApp(`${digits}@s.whatsapp.net`);
        const info = Array.isArray(res) ? res[0] : null;
        if (!info?.exists) {
          return { executed: true, metadata: await msg.reply(`❌ *+${digits}* is *not registered* on WhatsApp.`) };
        }
        return {
          executed: true,
          metadata: await msg.reply(`✅ *+${digits}* is registered on WhatsApp!\n> *JID:* \`${info.jid}\``),
        };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Lookup failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "reactmsg",
      alias: ["rmoji"],
      react: "✨",
      category: "tools",
      exp: 10,
      usage: "<emoji> (reply to message)",
      desc: "React to any replied message with a custom emoji via the bot.",
    },
    async (AnyaBotV3, msg, { args }) => {
      if (!msg.quoted?.key) {
        return { executed: false, metadata: await msg.reply("✨ Reply to the message you want to react to!") };
      }
      const emoji = args[0] || "🍁";
      const sent = await AnyaBotV3.sendMessage(msg.chat, { react: { text: emoji, key: msg.quoted.key } });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "editmsg",
      alias: ["editbot"],
      react: "📝",
      category: "owner",
      exp: 10,
      usage: "<new text> (reply to bot message)",
      desc: "Edit a message previously sent by the bot.",
    },
    async (AnyaBotV3, msg, { args, isOwner }) => {
      if (!isOwner) {
        return { executed: false, metadata: await msg.reply("👑 Only bot owner can use `editmsg`.") };
      }
      if (!msg.quoted?.key || !msg.quoted.fromMe) {
        return { executed: false, metadata: await msg.reply("📝 Reply to a message sent by the bot!") };
      }
      const newText = args.join(" ").trim();
      if (!newText) {
        return { executed: false, metadata: await msg.reply("📝 Provide the updated text!") };
      }
      const sent = await AnyaBotV3.sendMessage(msg.chat, { text: newText, edit: msg.quoted.key });
      return { executed: true, metadata: sent };
    },
  ),

  cmd(
    {
      name: "forward",
      alias: ["fwd"],
      react: "↪️",
      category: "owner",
      exp: 15,
      usage: "<number or jid> (reply to message)",
      desc: "Forward a replied message to another WhatsApp chat or group.",
    },
    async (AnyaBotV3, msg, { args, isOwner }) => {
      if (!isOwner) {
        return { executed: false, metadata: await msg.reply("👑 Only bot owner can use `forward`.") };
      }
      if (!msg.quoted) {
        return { executed: false, metadata: await msg.reply("↪️ Reply to any message to forward it!") };
      }
      const targetRaw = args[0] || "";
      const targetJid = targetRaw.includes("@")
        ? targetRaw
        : `${targetRaw.replace(/[^0-9]/g, "")}@s.whatsapp.net`;
      if (!targetRaw || targetJid.startsWith("@")) {
        return { executed: false, metadata: await msg.reply("↪️ Provide a target phone number or JID!") };
      }
      try {
        const sent = await AnyaBotV3.sendMessage(targetJid, { forward: msg.quoted.fakeObj || msg.quoted });
        await msg.reply(`✅ Forwarded message to \`${targetJid}\`.`);
        return { executed: true, metadata: sent };
      } catch (err) {
        return { executed: false, metadata: await msg.reply(`❎ Forward failed: ${err?.message || err}`) };
      }
    },
  ),

  cmd(
    {
      name: "pinterest",
      alias: ["pinimg"],
      react: "📌",
      category: "search",
      exp: 25,
      usage: "<search query>",
      desc: "Search high-resolution aesthetic images on Pinterest.",
    },
    async (AnyaBotV3, msg, { args, prefix, command }) => {
      const query = args.join(" ").trim();
      if (!query) {
        return {
          executed: false,
          metadata: await msg.reply(`📌 Provide a search query!\n> Example: \`${prefix + command} minimalist black wallpaper\``),
        };
      }
      const wait = await msg.reply(`📌 Searching Pinterest for *${query}*...`);
      try {
        const apiUrl = `https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(`/search/pins/?q=${query}`)}&data=${encodeURIComponent(JSON.stringify({ options: { query, scope: "pins" }, context: {} }))}`;
        const res = await fetch(apiUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36",
            "X-Requested-With": "XMLHttpRequest",
          },
        });
        let urls = [];
        if (res.ok) {
          const json = await res.json();
          const items = json?.resource_response?.data?.results || [];
          urls = items
            .map((p) => p?.images?.orig?.url || p?.images?.["736x"]?.url)
            .filter(Boolean)
            .slice(0, 3);
        }
        if (!urls.length) {
          return { executed: false, metadata: await msg.edit("❌ No Pinterest images found right now.", { key: wait?.key }) };
        }
        let last = null;
        for (let i = 0; i < urls.length; i++) {
          last = await AnyaBotV3.sendMessage(
            msg.chat,
            { image: { url: urls[i] }, caption: `📌 *${query}* (${i + 1}/${urls.length}) • ${Cg.BOT_NAME}` },
            { quoted: msg },
          );
        }
        await msg.edit(`✅ Sent ${urls.length} Pinterest result(s).`, { key: wait?.key }).catch(() => {});
        return { executed: true, metadata: last };
      } catch (err) {
        return { executed: false, metadata: await msg.edit(`❎ Pinterest failed: ${err?.message || err}`, { key: wait?.key }) };
      }
    },
  ),

  cmd(
    {
      name: "afk",
      react: "🌙",
      category: "owner",
      exp: 10,
      usage: "[reason | off]",
      desc: "Enable or disable Raganork-style Away-From-Keyboard auto-responder.",
    },
    async (_AnyaBotV3, msg, { args, isOwner }) => {
      if (!isOwner) {
        return { executed: false, metadata: await msg.reply("👑 Only the bot owner can toggle AFK mode.") };
      }
      const raw = args.join(" ").trim();
      if (/^off$/i.test(raw)) {
        afkStore.active = false;
        afkStore.repliedToday.clear();
        return { executed: true, metadata: await msg.reply(`✅ *AFK Mode Disabled* — Welcome back!`) };
      }
      afkStore.active = true;
      afkStore.reason = raw || "Busy right now — I'll reply soon.";
      afkStore.since = Date.now();
      afkStore.repliedToday.clear();
      return {
        executed: true,
        metadata: await msg.reply(`🌙 *AFK Mode Enabled*\n> *Reason:* ${afkStore.reason}\n> _Send \`afk off\` or any message to disable._`),
      };
    },
  ),

  /* ─────────────────────────── PASSIVE LISTENERS (SONGLIST REPLY & AFK) ─────────────────────────── */
  cmd(
    { on: ["text"] },
    async (AnyaBotV3, msg, { bot, isOwner, botLid }) => {
      if (bot?.worktype === "secbot") return;

      // 1) Interactive songlist number picker reply
      const quotedId = msg.quoted?.id || msg.quoted?.key?.id;
      const body = String(msg.body || msg.text || "").trim();
      if (quotedId && songPickCache.has(quotedId) && /^[1-5]$/.test(body)) {
        const entry = songPickCache.get(quotedId);
        if (entry.expiresAt >= Date.now()) {
          const picked = entry.results[Number(body) - 1];
          if (picked) {
            await deliverSelectedSong(AnyaBotV3, msg, picked);
            return;
          }
        } else {
          songPickCache.delete(quotedId);
        }
      }

      // 2) Raganork-style AFK auto-responder
      if (!afkStore.active) return;
      if (isOwner) {
        if (!/afk/i.test(body)) {
          afkStore.active = false;
          afkStore.repliedToday.clear();
          await msg.reply(`👋 *Welcome back!* AFK mode is now turned off.`);
        }
        return;
      }

      const mentionsOwner = msg.mentions?.includes(botLid) || msg.quoted?.fromMe;
      if (!msg.isPrivate && !mentionsOwner) return;

      const lastReplied = afkStore.repliedToday.get(msg.sender) || 0;
      if (Date.now() - lastReplied < 5 * 60 * 1000) return;
      afkStore.repliedToday.set(msg.sender, Date.now());

      const awaySecs = Math.max(1, Math.floor((Date.now() - afkStore.since) / 1000));
      const awayDur = func.secondsToDHMS ? func.secondsToDHMS(awaySecs) : `${awaySecs}s`;
      await msg.reply(
        `🌙 *${Cg.BOT_NAME} • OWNER IS AFK*\n> *Reason:* ${afkStore.reason}\n> *Away for:* ${awayDur}`,
      );
    },
  ),
];
