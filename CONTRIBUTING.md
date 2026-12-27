# Contributing to Voicebox

Thank you for your interest in contributing to Voicebox! This document provides guidelines and instructions for contributing.

## Code of Conduct

- Be respectful and inclusive
- Welcome newcomers and help them learn
- Focus on constructive feedback
- Respect different viewpoints and experiences

## Getting Started

This fork targets local dictation on Apple Silicon macOS. Install Xcode, Rust, Python 3.12, Bun, Git and [just](https://github.com/casey/just). Clone the repository and run `just setup` at its root. See [Development](docs/DEVELOPMENT.md) for the build and install paths.

- `just dev` starts the development app with a separate data directory. Port 17494 must be free.
- `just server` runs the API alone on port 17495.
- `just build-frontend` builds the web assets and `just build-server` builds the Apple Silicon sidecar.
- Choose Whisper or Parakeet in Settings. The development app shares the normal model cache unless you set `VOICEBOX_MODELS_DIR`. Use a temporary cache for destructive tests.

## Development Workflow

### 1. Create a Branch

```bash
git checkout -b feature/your-feature-name
# or
git checkout -b fix/your-bug-fix
```

### 2. Make Your Changes

- Write clean, readable code
- Follow existing code style
- Add comments for complex logic
- Update documentation as needed

### 3. Test Your Changes

- Test manually in the app
- Ensure backend API endpoints work
- Check for TypeScript/Python errors
- Verify UI components render correctly

### 4. Commit Your Changes

Use a short subject that names the change.

```bash
git commit -m "Add a shortcut for dictation"
git commit -m "Fix recording cleanup after an error"
```

### 5. Push and Create Pull Request

```bash
git push origin feature/your-feature-name
```

Describe the changes in a GitHub pull request. Include screenshots for interface changes and link related issues.

## Code Style

### TypeScript/React

- Use TypeScript strict mode
- Follow React best practices
- Use functional components with hooks
- Prefer named exports
- Format with Biome.

### Python

- Follow PEP 8 style guide
- Use type hints
- Use async/await for I/O operations
- Follow the Ruff configuration in `backend/pyproject.toml`.

### Rust

- Follow Rust conventions
- Use meaningful variable names
- Handle errors explicitly
- Format with `rustfmt`

## Project Structure

- `app/src` contains the React interface and its API client.
- `backend` contains the [dictation API](backend/README.md), storage and recognition engines.
- `tauri/src-tauri` contains the macOS app, keyboard handling and server lifecycle.
- `script` and `scripts` contain development and packaging commands.

## Areas for Contribution

### 🐛 Bug Fixes

- Check existing issues for bugs to fix
- Test your fix thoroughly
- Add tests if possible

### ✨ New Features

- Check the [project scope](README.md) before proposing work.
- Discuss major features in an issue first
- Keep features focused and well-scoped

### 📚 Documentation

- Improve README clarity
- Add code comments
- Write API documentation
- Create tutorials or guides

### 🎨 UI/UX Improvements

- Improve accessibility
- Enhance visual design
- Optimize performance
- Add animations/transitions

### 🔧 Infrastructure

- Improve build process
- Add CI/CD improvements
- Optimize bundle size
- Add testing infrastructure

## API Development

Define schemas in `backend/models.py`, register routes under `backend/routes` and implement the corresponding services. Run `./scripts/generate-api.sh` to export the schema locally and generate a reference client under `app/build/api`. The app uses the maintained client in `app/src/lib/api`. Update it and the [API documentation](backend/README.md) when the contract changes.

## Testing

Run `just typecheck`, `just test-frontend`, `just test-backend` and `just build-frontend`. For changes to the macOS app, run `cargo test --locked` from `tauri/src-tauri` with the sidecar built. See the [backend test guide](backend/tests/README.md) for isolated offline checks.

## Pull Request Process

1. **Update documentation** if needed
2. **Ensure code follows style guidelines**
3. **Test your changes thoroughly**
4. **Update CHANGELOG.md** with your changes
5. **Request review** from maintainers

### PR Checklist

- [ ] Code follows style guidelines
- [ ] Documentation updated
- [ ] Changes tested
- [ ] No breaking changes (or documented)
- [ ] CHANGELOG.md updated

## Release Process

Maintainers manage releases. The version targets are listed in `.bumpversion.cfg`. Check the generated lockfiles after a version bump. The pull request workflow verifies the frontend. For local packaging and installation, see [Development](docs/DEVELOPMENT.md).

## Questions

- Open an issue for bugs or feature requests
- Check existing issues and discussions
- Review the codebase to understand patterns

## Additional Resources

- [README.md](README.md) - Project overview
- [backend/README.md](backend/README.md) - API documentation
- [SECURITY.md](SECURITY.md) - Security policy
- [CHANGELOG.md](CHANGELOG.md) - Version history

## License

By contributing, you agree that your contributions will be licensed under the MIT License.

---

Thank you for contributing to Voicebox! 🎉
