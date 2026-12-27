export const MACEDONIAN_ALPHABET = "А Б В Г Д Ѓ Е Ж З Ѕ И Ј К Л Љ М Н Њ О П Р С Т Ќ У Ф Х Ц Ч Џ Ш".split(" ");
export const STORAGE_KEYS = { nickname: "brza:nickname", audio: "brza:audio" } as const;
export function validateNickname(value: string): string | null {
  const nickname = value.trim();
  if (nickname.length < 2) return "Внеси прекар со најмалку 2 знаци.";
  if (nickname.length > 20) return "Прекарот може да има најмногу 20 знаци.";
  if (!/^[\p{L}\p{N}_ -]+$/u.test(nickname)) return "Користи букви, бројки, празно место, цртичка или долна црта.";
  return null;
}
