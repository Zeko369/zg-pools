"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useLanguage } from "./language-provider";

const options = [
  { value: "system", Icon: Monitor },
  { value: "light", Icon: Sun },
  { value: "dark", Icon: Moon },
] as const;

export function ThemeSwitcher() {
  const { t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <ToggleGroup
      type="single"
      spacing={0.5}
      className="theme-switcher shrink-0 rounded-full border border-foreground/15 p-0.5"
      aria-label={t.theme}
      value={mounted ? (theme ?? "") : ""}
      disabled={!mounted}
      onValueChange={(value) => {
        if (value) setTheme(value);
      }}
    >
      {options.map(({ value, Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={t.themes[value]}
          title={t.themes[value]}
          className="size-7 rounded-full p-0 text-muted-foreground hover:bg-foreground/10 hover:text-foreground data-[state=on]:bg-foreground/15 data-[state=on]:text-foreground"
        >
          <Icon aria-hidden="true" />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
