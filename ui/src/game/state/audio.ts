/** The one sound engine of the game. It stays silent until the player's first tap or key. */
import { PentatonicAudioEngine } from "../audio/synth";

export const audio = new PentatonicAudioEngine();
