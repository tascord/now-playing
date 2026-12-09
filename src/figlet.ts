import { spawnSync } from "node:child_process";
import { join } from "node:path";

export enum Font {
    BeyondBlue = 'beyond-blue',
    Hp2640Largetype = 'hp2640-largetype',
    PhmBeyondneoBlue = 'phm-beyondneo-blue',
    PhmBeyondneoCyan = 'phm-beyondneo-cyan',
    PhmBeyondneoGold = 'phm-beyondneo-gold',
    PhmBeyondneoGreen = 'phm-beyondneo-green',
    PhmBeyondneoMono = 'phm-beyondneo-mono',
    PhmBeyondneoOrange = 'phm-beyondneo-orange',
    PhmBeyondneoPink = 'phm-beyondneo-pink',
    PhmBeyondneoPurple = 'phm-beyondneo-purple',
    PhmBeyondneoRed = 'phm-beyondneo-red',
    PhmBeyondneoSilver = 'phm-beyondneo-silver',
    PhmBeyondneoYellow = 'phm-beyondneo-yellow',
    PhmBlocky = 'phm-blocky',
    PhmBlockyReverse = 'phm-blocky-reverse',
    PhmC64 = 'phm-c64',
    PhmCga = 'phm-cga',
    PhmChisel = 'phm-chisel',
    PhmDos = 'phm-dos',
    PhmDosSquare = 'phm-dos-square',
    PhmDosv = 'phm-dosv',
    PhmHdos = 'phm-hdos',
    PhmLargetype = 'phm-largetype',
    PhmLcdmatrix = 'phm-lcdmatrix',
    PhmLeds = 'phm-leds',
    PhmMinecraft = 'phm-minecraft',
    PhmRounded = 'phm-rounded',
    PhmShinonome = 'phm-shinonome',
    PhmSlanted = 'phm-slanted',
    PhmSmallvt = 'phm-smallvt',
    PhmThomson = 'phm-thomson',
    PhmVga = 'phm-vga',
    PhmVgaSquare = 'phm-vga-square',
}

export default function fig(font: Font, text: string) {
    let fontLocation = join(__dirname, '../fonts/', font.toString() + '.flf');
    return spawnSync('figlet', ['-f', fontLocation, '-C', 'utf8', text]).stdout.toString();
}
































