#include <SDL2/SDL.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    if (SDL_Init(SDL_INIT_VIDEO) != 0) return 2;
    int result = 0;
    if (!strcmp(argv[1], "--question")) {
        const SDL_MessageBoxButtonData buttons[] = {
            {SDL_MESSAGEBOX_BUTTON_ESCAPEKEY_DEFAULT, 0, "Cancel"},
            {SDL_MESSAGEBOX_BUTTON_RETURNKEY_DEFAULT, 1, "Continue"}
        };
        const SDL_MessageBoxData data = {SDL_MESSAGEBOX_INFORMATION, NULL, argv[2], argv[3], 2, buttons, NULL};
        int selected = 0;
        result = SDL_ShowMessageBox(&data, &selected) == 0 ? (selected == 1 ? 0 : 1) : 2;
    } else {
        result = SDL_ShowSimpleMessageBox(!strcmp(argv[1], "--error") ? SDL_MESSAGEBOX_ERROR : SDL_MESSAGEBOX_INFORMATION, argv[2], argv[3], NULL) == 0 ? 0 : 2;
    }
    SDL_Quit();
    return result;
}
