{ pkgs, lib, config, inputs, ... }:

{
  packages = with pkgs; [ 
    git
    nodejs
    pkg-config
    portaudio
    playerctl
    catimg
    figlet
    alsa-utils
    pipewire
    wireplumber
  ];
}
