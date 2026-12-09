{
  description = "Now Playing terminal UI";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      supportedSystems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
    in
    {
      packages = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
          runtimeInputs = with pkgs; [
            playerctl
            catimg
            figlet
            wireplumber
            pipewire
          ];
        in
        {
          default = pkgs.buildNpmPackage {
            pname = "now-playing";
            version = "1.0.0";

            src = ./.;

            npmDepsHash = "sha256-b+I/aid0XzJ4kxS0CUWSnKujT8Nu2vDaHGUu7F9r7XA=";

            nativeBuildInputs = with pkgs; [ pkg-config makeWrapper ];
            buildInputs = with pkgs; [ vips ];

            npmBuildScript = "build";

            postInstall = ''
              mkdir -p $out/lib/node_modules/now-playing/fonts
              cp -r fonts/*.flf $out/lib/node_modules/now-playing/fonts/
            '';

            nativeInstallCheckPhase = ''
              npm test --if-present
            '';

            meta = with pkgs.lib; {
              description = "Terminal UI for the currently playing media";
              mainProgram = "np";
              platforms = platforms.linux;
            };

            dontStrip = true;

            postFixup = ''
              wrapProgram $out/bin/np \
                --prefix PATH : ${pkgs.lib.makeBinPath runtimeInputs}
            '';
          };

          np = self.packages.${system}.default;
        });

      apps = forAllSystems (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.default}/bin/np";
        };
        np = self.apps.${system}.default;
      });

      devShells = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              nodejs
              pkg-config
              vips
              playerctl
              catimg
              figlet
              wireplumber
              pipewire
            ];
          };
        });
    };
}
