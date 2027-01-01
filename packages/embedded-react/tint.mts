/*
 * Copyright 2026 Cory Lamming
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Colour for the lines the CLI prints.

export const GREEN = 32;
export const RED = 31;

/**
 * Text in a colour, on a terminal that shows colour.
 *
 * @param stream  Where the text goes.
 * @param colour  The colour's SGR code.
 * @param text  The text.
 *
 * @returns The text, coloured unless the stream is a file or a pipe, or NO_COLOR is set.
 */
export function tinted(
  stream: NodeJS.WriteStream,
  colour: number,
  text: string,
): string {
  return stream.isTTY && !process.env.NO_COLOR
    ? `\x1b[${colour}m${text}\x1b[0m`
    : text;
}
