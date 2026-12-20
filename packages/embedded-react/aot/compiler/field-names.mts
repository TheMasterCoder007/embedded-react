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

/*
 * The names fields are kept under once their classes are compiled away, and how the app writes them.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** Joins an instance and a field in the field's name, which no JS name or object path can be. */
export const FIELD_SEPARATOR = '::';

/** The one field of the instance a module-level `let` is kept as, which no JS name can be. */
export const LET_FIELD = '=';

/** Starts the name of the class a module-level `let` is an instance of, which no JS name can. */
export const LET_CLASS = 'let ';

/** Starts the name of the class an object literal with methods is an instance of, which no JS name can. */
export const OBJECT_CLASS = 'object ';

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A member's name as the app writes it.
 *
 * @param holder  What the app reaches its instance by.
 * @param name  The member.
 *
 * @returns `counter.count`, or `hits` for a module-level `let`.
 */
export const memberDisplay = (holder: string, name: string): string =>
  name === LET_FIELD ? holder : `${holder}.${name}`;

/**
 * Field names as the app writes them, in a name or in a message that holds some.
 *
 * @param text  The text, with each field as it is kept: `counter::count`.
 *
 * @returns The text with `counter.count` in its place, and `hits` for a module-level `let`.
 */
export const fieldDisplay = (text: string): string =>
  text
    .replaceAll(`${FIELD_SEPARATOR}${LET_FIELD}`, '')
    .replaceAll(FIELD_SEPARATOR, '.');
