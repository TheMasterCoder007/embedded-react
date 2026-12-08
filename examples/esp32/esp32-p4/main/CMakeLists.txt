# Hot reload over the USB port, for development: `idf.py -DER_HOTRELOAD=1 build flash`, then
# `npx embedded-react dev --device --aot`. Off by default, so a release firmware carries no receiver.
option(ER_HOTRELOAD "Enable hot reload over USB (dev only)" OFF)

idf_component_register(SRCS "main.c" "touch.c" "display.c" "render_worker.c"
        INCLUDE_DIRS ".")

target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_HOTRELOAD=$<BOOL:${ER_HOTRELOAD}>)
