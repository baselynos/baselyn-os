// Phone layout switch. Keep PHONE_QUERY in step with the "Phones" block in styles.css.
import { useEffect, useState } from "react";

export const PHONE_QUERY = "(max-width: 700px)";

export const isPhone = () => matchMedia(PHONE_QUERY).matches;

export function usePhone() {
  const [phone, setPhone] = useState(isPhone);
  useEffect(() => {
    const mq = matchMedia(PHONE_QUERY);
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

/** Whether the window has room for the column beside a document's page (Helper, Comments, AI check: a phone doesn't,
 *  and the page gets the width). The document editor (office/doc/side.tsx) and School's Show the lines both ask. */
const SIDE_QUERY = "(min-width: 761px)";
export function useRoomForSide() {
  const [room, setRoom] = useState(() => typeof matchMedia === "undefined" || matchMedia(SIDE_QUERY).matches);
  useEffect(() => { if (typeof matchMedia === "undefined") return; const m = matchMedia(SIDE_QUERY), on = () => setRoom(m.matches); m.addEventListener("change", on); return () => m.removeEventListener("change", on); }, []);
  return room;
}
