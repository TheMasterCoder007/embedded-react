import {savedData} from 'embedded-react';
import type {Int} from 'embedded-react';

interface AppData {
    brightness: Int;
    theme: Int;
    isFahrenheit: boolean;
    heatSetpoint: number;
    coolSetpoint: number;
    mode: Int;
}

export const Saved = savedData<AppData>({
    brightness: 80,
    theme: 0,
    isFahrenheit: false,
    heatSetpoint: 20.0,
    coolSetpoint: 24.0,
    mode: 0,
});