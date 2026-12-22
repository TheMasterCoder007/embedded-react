# Fails when a public header or an exported symbol lacks the er_ prefix.
# Run with -DINCLUDE_DIR=<engine/include> -DLIBRARY=<the engine archive> -DNM=<nm>.

file(GLOB headers RELATIVE "${INCLUDE_DIR}" "${INCLUDE_DIR}/*")
foreach (header IN LISTS headers)
    if (NOT header MATCHES "^er_[a-z0-9_]+\\.h$")
        message(SEND_ERROR "engine/include/${header}: public headers are named er_*.h")
    endif ()
endforeach ()

execute_process(COMMAND "${NM}" -g "${LIBRARY}" OUTPUT_VARIABLE symbols RESULT_VARIABLE status ERROR_QUIET)
if (NOT status EQUAL 0)
    message(FATAL_ERROR "${NM} could not read ${LIBRARY}")
endif ()
string(REPLACE "\n" ";" symbol_lines "${symbols}")
foreach (line IN LISTS symbol_lines)
    # A defined symbol: address, type letter, name. Mach-O names carry a leading underscore.
    if (line MATCHES "^[0-9a-fA-F]+ [A-TV-Z] _?([A-Za-z0-9_]+)$")
        set(name "${CMAKE_MATCH_1}")
        if (NOT name MATCHES "^(er_|ER_)")
            message(SEND_ERROR "${name}: exported engine symbols start with er_")
        endif ()
    endif ()
endforeach ()
