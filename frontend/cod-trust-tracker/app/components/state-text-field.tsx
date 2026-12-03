import { useState } from "react";
import { TextField } from "@shopify/polaris";
import type { TextFieldProps } from "@shopify/polaris";

type Props = Omit<TextFieldProps, "value" | "onChange" | "autoComplete"> & { initialValue?: string };

/**
 * Polaris TextField is controlled-only and drops keystrokes without value and onChange.
 * Use this for plain form inputs that need no state outside the field, including fields rendered in a list.
 */
export function StateTextField({ initialValue = "", ...props }: Props) {
  const [value, setValue] = useState(initialValue);
  return <TextField {...props} autoComplete="off" value={value} onChange={setValue} />;
}
