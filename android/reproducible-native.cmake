# Keeps absolute paths out of the native libraries the build compiles (the
# app's own and those of React Native libraries), so the APK rebuilds byte for
# byte from another checkout or another machine (#162).
#
# Paths reach a library two ways: through its debug info and symbol table,
# which are stripped from the APK but feed the library's build id, and
# through __FILE__ in assertions and logging. They are rewritten here: the
# checkout, the Gradle user home (where React Native's headers are unpacked),
# the NDK and its host's toolchain, and the CMake build folder (whose name is
# a hash of absolute paths) each become a fixed stand-in.
#
# android/build.gradle passes this file as CMAKE_PROJECT_INCLUDE to every
# CMake build, with CHICORY_ROOTS (the checkout's path, and its canonical form
# when that differs) and CHICORY_GRADLE_HOME. CMake includes it after each
# project() call, and the guard keeps it to the first, whose options every
# subdirectory inherits.
include_guard(GLOBAL)

set(_chicory_maps "${CHICORY_GRADLE_HOME}=/gradle-home")
if(ANDROID_NDK)
  list(APPEND _chicory_maps "${ANDROID_NDK}=/ndk")
endif()
if(CMAKE_SYSROOT)
  # toolchains/llvm/prebuilt/<host>, which names the build machine's system.
  get_filename_component(_chicory_ndk_host "${CMAKE_SYSROOT}" DIRECTORY)
  list(APPEND _chicory_maps "${_chicory_ndk_host}=/ndk-host")
endif()
foreach(_chicory_root IN LISTS CHICORY_ROOTS)
  list(APPEND _chicory_maps "${_chicory_root}=/chicory")
endforeach()
list(APPEND _chicory_maps "${CMAKE_BINARY_DIR}=/cmake-build")

# Clang applies the last map that matches, so the most specific come last.
add_compile_options(-ffile-compilation-dir=.)
foreach(_chicory_map IN LISTS _chicory_maps)
  add_compile_options("-ffile-prefix-map=${_chicory_map}")
endforeach()

# The maps do not reach the path a source is compiled from, which ThinLTO
# hashes into symbol names, so every compile names its source relative to the
# build folder instead (compile-relative.js). Node runs the JavaScript bundling
# too; without it on the PATH the build still works, just less reproducibly.
find_program(_chicory_node node)
if(_chicory_node)
  set(_chicory_launcher
    "${_chicory_node};${CMAKE_CURRENT_LIST_DIR}/compile-relative.js")
  set(CMAKE_C_COMPILER_LAUNCHER "${_chicory_launcher}")
  set(CMAKE_CXX_COMPILER_LAUNCHER "${_chicory_launcher}")
endif()
