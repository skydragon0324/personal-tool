import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";

/**
 * Tells screen readers which page opened, as Next.js did. The browser only does this itself when
 * the whole page loads, so the first page is not announced here.
 *
 * App renders this after the page, so a page that sets its title does so first.
 */
export function RouteAnnouncer() {
  const { pathname, search, hash } = useLocation();
  const address = `${pathname}${search}${hash}`;
  const previous = useRef(address);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (previous.current === address) return;
    previous.current = address;
    setMessage(document.title || document.querySelector("h1")?.textContent || address);
  }, [address]);

  return (
    <p id="route-announcer" role="alert" aria-live="assertive" className="sr-only">
      {message}
    </p>
  );
}
