// A new presentation: one title slide in the plain theme.
import { newDeck, serializeDeck } from "./model";
export const blankDeck = async (title: string) => serializeDeck(newDeck(title));
