// A transfer starts from a page the phone opened. Keep the destination's lasting path while it stages the bytes.
const offers = new Map<string, { key: string; at: number }>();
const AGE = 30 * 60_000;
export const projectUploadOffer = (path: string, dir: string[] | null) => JSON.stringify([path, dir]);

export function rememberProjectUpload(device: string, key: string) {
  offers.delete(device);
  if (offers.size >= 512) offers.delete(offers.keys().next().value!);
  offers.set(device, { key, at: Date.now() });
}

export function lastProjectUpload(device: string) {
  const offer = offers.get(device);
  return offer && Date.now() - offer.at <= AGE ? offer.key : undefined;
}

// A clip's page (Content → Film), where Record It sends a take the same way ("project"). Kept apart from the project
// offer, so going to film something never makes a project page still open on the phone forget its folder. The page is
// opened first, then the camera is set up and the clip filmed, so it lasts the day.
const filming = new Map<string, number>(), FILM_AGE = 12 * 60 * 60_000;
export function rememberFilmPage(device: string) {
  filming.delete(device);
  if (filming.size >= 512) filming.delete(filming.keys().next().value!);
  filming.set(device, Date.now());
}
export const onFilmPage = (device: string) => Date.now() - (filming.get(device) ?? -Infinity) <= FILM_AGE;
