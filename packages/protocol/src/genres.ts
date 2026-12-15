/**
 * Genre names a request can name outright before mate has ever heard of them — so "write me a
 * bossa nova tune" gets its form and band before the one brief, not after a wasted one. Names
 * only, not recipes (mate ships none): matching one means a form and a band are written for it,
 * each a model call, which is why the list leaves out words a drummer uses for something else —
 * bare "soul" ("play it with soul"), "house", "swing" (a feel), "trap" (the kit), "drill" (a
 * practice drill), "garage", "dance". Their compound names are in ("neo soul", "deep house").
 * Matched by `genreKey`, one word or an adjacent pair at a time, so every name is one or two
 * words; the library's own genres are matched first and keep their own spelling.
 */
export const GENRE_NAMES = [
  "funk", "jazz", "blues", "rock", "metal", "punk", "grunge", "emo", "shoegaze", "post rock", "math rock",
  "indie rock", "prog", "pop", "city pop", "synthwave", "disco", "motown", "gospel", "neo soul",
  "northern soul", "rnb", "r&b", "hip hop", "boom bap", "trip hop", "lofi", "lo fi", "grime", "dubstep",
  "dnb", "jungle", "breakbeat", "deep house", "tech house", "techno", "trance", "ambient", "chillwave",
  "reggae", "dub", "ska", "dancehall", "reggaeton", "afrobeat", "afrobeats", "amapiano", "highlife",
  "kwaito", "bossa nova", "samba", "salsa", "cumbia", "latin", "flamenco", "tango", "baile funk",
  "country", "bluegrass", "americana", "folk", "zydeco", "second line", "bebop", "hyperpop",
  "footwork", "future beats",
] as const;
