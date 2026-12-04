import React, { useState, useMemo, useEffect } from "react";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Box, Text, useInput } from "ink";
import { theme } from "../theme";
import { computeAutocomplete, applySuggestion } from "../../autocomplete/engine";
import { AutocompletePopup, POPUP_TOTAL_HEIGHT } from "./AutocompletePopup";
import { glyphs } from "../glyphs";
import { cellWidth } from "../../display/cells";

export { POPUP_TOTAL_HEIGHT };

export interface InputBoxProps {
  onSubmit: (value: string, images?: Array<{ mimeType: string; data: string; offset: number }>) => void;
  isDisabled?: boolean;
  disabledMessage?: string;
  placeholder?: string;
  history?: string[];
  width?: number;
  availableModels?: string[];
  cwd?: string;
  onTab?: () => void;
  onInspect?: () => void;
  isThinking?: boolean;
  thinkingText?: string;
}

const execFileAsync = promisify(execFile);
const IMAGE_MARKER = "\uFFFC";
const CLIPBOARD_IMAGE_SWIFT = `import AppKit\nif let image = NSPasteboard.general.readObjects(forClasses: [NSImage.self])?.first as? NSImage, let data = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data), let png = bitmap.representation(using: .png, properties: [:]) { print(png.base64EncodedString()) } else { exit(2) }`;

export function InputBox({
  onSubmit,
  isDisabled = false,
  disabledMessage,
  placeholder: customPlaceholder,
  history = [],
  width: customWidth,
  availableModels = [],
  cwd,
  onTab,
  onInspect,
  isThinking = false,
  thinkingText,
}: InputBoxProps) {
  const [value, setValue] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isPopupDismissed, setIsPopupDismissed] = useState(false);
  const [popupAnimationProgress, setPopupAnimationProgress] = useState(0);
  const [images, setImages] = useState<Array<{ mimeType: string; data: string; offset: number }>>([]);
  const [pasteNotice, setPasteNotice] = useState("");

  const width = Math.max(40, customWidth ?? (process.stdout.columns ? process.stdout.columns : 80));

  /* Compute suggestions and dim inline ghost text based on active input */
  const autoResult = useMemo(() => {
    if (isPopupDismissed || !value.trim() || isDisabled) {
      return { suggestions: [], selectedIndex: 0, ghostText: undefined };
    }
    return computeAutocomplete(
      {
        input: value,
        cursorPos,
        history,
        cwd,
        availableModels,
      },
      selectedIndex
    );
  }, [value, cursorPos, history, cwd, availableModels, selectedIndex, isPopupDismissed, isDisabled]);

  const { suggestions, ghostText } = autoResult;

  /* The suggestion popup is active for slash commands and file mentions */
  const isCommandOrMention = Boolean(
    (value.startsWith("/") || value.includes("@")) &&
      !isPopupDismissed &&
      !isDisabled
  );

  useEffect(() => {
    if (!isCommandOrMention) {
      setPopupAnimationProgress(0);
      return;
    }

    const startedAt = Date.now();
    const durationMs = 168;
    const timer = setInterval(() => {
      const progress = Math.min(1, (Date.now() - startedAt) / durationMs);
      setPopupAnimationProgress(progress);
      if (progress >= 1) clearInterval(timer);
    }, 24);
    return () => clearInterval(timer);
  }, [isCommandOrMention]);

  useInput((input, key) => {
    if (isDisabled) return;

    if ((key.meta || key.ctrl) && input.toLowerCase() === "v") {
      if (process.platform !== "darwin") { setPasteNotice("clipboard image paste is currently supported on macOS"); return; }
      void execFileAsync("swift", ["-e", CLIPBOARD_IMAGE_SWIFT], { maxBuffer: 12_000_000 }).then(({ stdout }) => {
        const data = stdout.trim();
        if (!data || data.length > 10_000_000) throw new Error("clipboard image is empty or too large");
        const image = { mimeType: "image/png", data, offset: cursorPos };
        setImages(prev => [...prev.map(item => item.offset >= cursorPos ? { ...item, offset: item.offset + 1 } : item), image]);
        setValue(prev => prev.slice(0, cursorPos) + IMAGE_MARKER + prev.slice(cursorPos));
        setCursorPos(pos => pos > cursorPos ? pos + 1 : cursorPos + 1);
        setPasteNotice("");
      }).catch(() => setPasteNotice("clipboard has no supported image"));
      return;
    }

    /* Ignore terminal mouse tracking SGR escape sequences */
    if (input.includes("<") && (input.includes(";") || input.includes("M") || input.includes("m"))) {
      return;
    }

    /* Escape: dismiss suggestion popup and ghost text */
    if (key.escape) {
      if (isCommandOrMention) {
        setIsPopupDismissed(true);
        return;
      }
    }

    /* Tab: accept highlighted suggestion, inline ghost text, or trigger onTab callback */
    if (key.tab || input === "\t") {
      if (isCommandOrMention && suggestions.length > 0) {
        const activeItem = suggestions[autoResult.selectedIndex];
        if (activeItem) {
          const applied = applySuggestion(value, cursorPos, activeItem);
          setValue(applied.newValue);
          setCursorPos(applied.newCursorPos);
          setSelectedIndex(0);
          return;
        }
      } else if (ghostText && cursorPos === value.length) {
        setValue((prev) => prev + ghostText);
        setCursorPos((prev) => prev + ghostText.length);
        return;
      } else if (onTab) {
        onTab();
        return;
      }
    }

    if (key.return) {
      // Enter submits exactly what was typed. Tab is the explicit completion key;
      // accepting a suggestion here used to replace `/attack host --auth ref`
      // (or other commands with arguments) with just the command name.
      const plainValue = value.replaceAll(IMAGE_MARKER, "");
      const leadingWhitespace = plainValue.length - plainValue.trimStart().length;
      const trimmed = plainValue.trim();
      if (!trimmed && images.length === 0) return;
      if (
        trimmed === "exit" ||
        trimmed === "/exit" ||
        trimmed === ":q" ||
        trimmed === "quit"
      ) {
        process.exit(0);
      }
      setValue("");
      setCursorPos(0);
      setHistoryIndex(-1);
      setSelectedIndex(0);
      setIsPopupDismissed(false);
      onSubmit(trimmed, images.map(image => ({ ...image, offset: Math.max(0,
        value.slice(0, image.offset).replaceAll(IMAGE_MARKER, "").length - leadingWhitespace) })));
      setImages([]);
      setPasteNotice("");
      return;
    }

    // With an empty text field, Backspace removes the most recently pasted image.
    if (key.ctrl && input === "a") {
      setCursorPos(0);
      return;
    }

    if (key.ctrl && input === "e") {
      setCursorPos(value.length);
      return;
    }

    if (key.ctrl && input === "u") {
      setValue("");
      setCursorPos(0);
      setSelectedIndex(0);
      return;
    }

    if (key.ctrl && input === "w") {
      const before = value.slice(0, cursorPos);
      const trimmed = before.trimEnd();
      const lastSpace = trimmed.lastIndexOf(" ");
      const newPos = lastSpace === -1 ? 0 : lastSpace + 1;
      setValue(value.slice(0, newPos) + value.slice(cursorPos));
      setCursorPos(newPos);
      setSelectedIndex(0);
      setIsPopupDismissed(false);
      return;
    }

    /* Up Arrow: scroll suggestions if in command/mention mode, otherwise history */
    if (key.upArrow) {
      if (isCommandOrMention && suggestions.length > 0) {
        setSelectedIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
        return;
      }

      if (history.length > 0) {
        const nextIndex = historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(nextIndex);
        const histVal = history[nextIndex];
        setValue(histVal);
        setCursorPos(histVal.length);
        setIsPopupDismissed(true);
        return;
      }
    }

    /* Down Arrow: scroll suggestions if in command/mention mode, otherwise history */
    if (key.downArrow) {
      if (isCommandOrMention && suggestions.length > 0) {
        setSelectedIndex((prev) => (prev >= suggestions.length - 1 ? 0 : prev + 1));
        return;
      }

      if (history.length > 0) {
        if (historyIndex >= 0 && historyIndex < history.length - 1) {
          const nextIndex = historyIndex + 1;
          setHistoryIndex(nextIndex);
          const histVal = history[nextIndex];
          setValue(histVal);
          setCursorPos(histVal.length);
          setIsPopupDismissed(true);
        } else {
          setHistoryIndex(-1);
          setValue("");
          setCursorPos(0);
          setIsPopupDismissed(false);
        }
        return;
      }
    }

    if (key.leftArrow) {
      setCursorPos((prev) => Math.max(0, prev - 1));
      return;
    }

    /* Right Arrow: if input is empty and no ghost text, open thread inspector; otherwise accept ghost text or move cursor */
    if (key.rightArrow) {
      if (value.length === 0 && !ghostText && onInspect) {
        onInspect();
        return;
      }
      if (cursorPos === value.length && ghostText) {
        setValue((prev) => prev + ghostText);
        setCursorPos((prev) => prev + ghostText.length);
        return;
      }
      setCursorPos((prev) => Math.min(value.length, prev + 1));
      return;
    }

    if (key.backspace || key.delete) {
      const adjacentImage = images.findIndex(image => image.offset === (key.backspace ? cursorPos - 1 : cursorPos));
      if (adjacentImage >= 0) {
        const markerPos = images[adjacentImage].offset;
        setImages(prev => prev.filter((_, index) => index !== adjacentImage).map(image => image.offset > markerPos ? { ...image, offset: image.offset - 1 } : image));
        setValue(prev => prev.slice(0, markerPos) + prev.slice(markerPos + 1));
        if (key.backspace) setCursorPos(pos => Math.max(0, pos - 1));
        return;
      }
      if (cursorPos > 0) {
        if (value[cursorPos - 1] === IMAGE_MARKER) return;
        setValue((prev) => prev.slice(0, cursorPos - 1) + prev.slice(cursorPos));
        setImages(prev => prev.map(image => image.offset >= cursorPos ? { ...image, offset: image.offset - 1 } : image));
        setCursorPos((prev) => prev - 1);
        setSelectedIndex(0);
        setIsPopupDismissed(false);
      }
      return;
    }

    /* Regular character typing */
    if (input.length === 1 && input.charCodeAt(0) >= 32) {
      setValue((prev) => prev.slice(0, cursorPos) + input + prev.slice(cursorPos));
      setImages(prev => prev.map(image => image.offset >= cursorPos ? { ...image, offset: image.offset + 1 } : image));
      setCursorPos((prev) => prev + 1);
      setSelectedIndex(0);
      setIsPopupDismissed(false);
      return;
    }

    /* Multi-character paste */
    if (input.length > 1 && !input.includes("\x1b") && !input.includes("<")) {
      const pasted = input.replace(/\r\n?/g, "\n");
      setValue((prev) => prev.slice(0, cursorPos) + pasted + prev.slice(cursorPos));
      setImages(prev => prev.map(image => image.offset >= cursorPos ? { ...image, offset: image.offset + pasted.length } : image));
      setCursorPos((prev) => prev + pasted.length);
      setSelectedIndex(0);
      setIsPopupDismissed(false);
      return;
    }
  });

  const promptPrefix = "→ ";
  const popupEase = 1 - Math.pow(1 - popupAnimationProgress, 3);
  const popupOffset = Math.round((1 - popupEase) * POPUP_TOTAL_HEIGHT);
  const innerWidth = Math.max(10, width - 4);
  const availWidth = Math.max(10, innerWidth - promptPrefix.length);

  const boxBorderColor = isDisabled
    ? theme.borderSubtle
    : value.length > 0 || images.length > 0
    ? theme.accent
    : theme.borderSubtle;

  if (isDisabled) {
    const disabledMsg = disabledMessage || "processing task... [esc] to stop";
    return (
      <Box
        height={3}
        width={width}
        borderStyle="single"
        backgroundColor={theme.bg}
        borderBackgroundColor={theme.bg}
        borderColor={theme.borderSubtle}
        paddingX={1}
        overflow="hidden"
      >
        <Text wrap="truncate-end">
          <Text color={theme.muted} bold>
            {promptPrefix}
          </Text>
          <Text color={theme.muted}>{disabledMsg}</Text>
        </Text>
      </Box>
    );
  }

  let contentNode: React.ReactNode;

  if (value.length === 0 && images.length === 0) {
    const placeholder = customPlaceholder ?? "ask a question or describe a task...";
    const cleanPlaceholder = placeholder.trimStart();
    contentNode = (
      <Text wrap="truncate-end">
        <Text color={theme.accentBright} bold>
          {promptPrefix}
        </Text>
        <Text backgroundColor={theme.text} color={theme.bg}>
          {" "}
        </Text>
        <Text color={theme.muted}> {cleanPlaceholder}</Text>
      </Text>
    );
  } else {
    const nodes: React.ReactNode[] = [<Text key="prefix" color={theme.accentBright} bold>{promptPrefix}</Text>];
    const chipLabel = (index: number) => ` ▣ image ${index + 1} `;
    const units: Array<{ text: string; width: number; imageIndex?: number; char?: string }> = [];
    let visualCursor = 0;
    let imageIndex = 0;
    let pos = 0;
    for (const char of value) {
      if (pos === cursorPos) visualCursor = units.reduce((sum, unit) => sum + unit.width, 0);
      if (value[pos] === IMAGE_MARKER) {
        const text = chipLabel(imageIndex);
        units.push({ text, width: text.length, imageIndex });
        imageIndex++;
      } else {
        // Keep pasted multiline prompts intact for submission, but render line
        // breaks visibly in this deliberately single-row input viewport.
        const text = char === "\n" ? "↵" : char === "\t" ? "⇥" : char;
        units.push({ text, width: cellWidth(text), char: text });
      }
      pos += char.length;
    }
    if (cursorPos >= value.length) visualCursor = units.reduce((sum, unit) => sum + unit.width, 0);
    const start = Math.max(0, visualCursor - availWidth + 1);
    const end = start + availWidth;
    let column = 0;
    units.forEach((unit, index) => {
      const unitStart = column;
      const unitEnd = column + unit.width;
      column = unitEnd;
      if (unitEnd <= start || unitStart >= end) return;
      if (unit.imageIndex !== undefined) {
        if (unitStart >= start && unitEnd <= end) nodes.push(<Text key={`image-${index}`} backgroundColor="#123b25" color="#a7f3b4" bold>{unit.text}</Text>);
        return;
      }
      const cursorHere = unitStart === visualCursor;
      nodes.push(<Text key={`text-${index}`} backgroundColor={cursorHere ? theme.text : undefined} color={cursorHere ? theme.bg : theme.text}>{unit.char}</Text>);
    });
    if (visualCursor >= column - start && visualCursor === column) nodes.push(<Text key="cursor-end" backgroundColor={theme.text} color={theme.bg}> </Text>);
    contentNode = <Text wrap="truncate-end">{nodes}</Text>;
  }

  return (
    <Box position="relative" flexDirection="column" width={width} height={pasteNotice ? 4 : 3}>
      {isCommandOrMention && (
        <Box position="absolute" bottom={(pasteNotice ? 4 : 3) - popupOffset} width={width}>
          <AutocompletePopup
            suggestions={suggestions}
            selectedIndex={autoResult.selectedIndex}
            width={width}
          />
        </Box>
      )}

      <Box
        height={3}
        width={width}
        borderStyle="single"
        backgroundColor={theme.bg}
        borderBackgroundColor={theme.bg}
        borderColor={boxBorderColor}
        paddingX={1}
        overflow="hidden"
      >
        {contentNode}
      </Box>
      {pasteNotice && <Text color={theme.warning}>{pasteNotice}</Text>}
    </Box>
  );
}
