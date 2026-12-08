import { Button as BaseButton } from "@base-ui/react/button";
import type { ComponentPropsWithRef } from "react";
import "./button.css";

type ButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "solid" | "outline" | "ghost";
  iconOnly?: boolean;
};

export function Button({ variant = "outline", iconOnly = false, className, type = "button", ...props }: ButtonProps) {
  return <BaseButton {...props} type={type} className={["ui-button", className].filter(Boolean).join(" ")}
    data-variant={variant} data-icon-only={iconOnly || undefined} />;
}
