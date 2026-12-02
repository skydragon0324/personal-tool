import { forwardRef } from "react";
import { Link as RouterLink, type LinkProps as RouterLinkProps } from "react-router";

export interface LinkProps extends Omit<RouterLinkProps, "to"> {
  href: string;
}

/** A link to another page of the app. It takes `href`, like a normal link, and does not reload the page. */
const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ href, ...props }, ref) {
  return <RouterLink {...props} ref={ref} to={href} />;
});

export default Link;
