import XCTest

@MainActor
final class RestaurantAudit: XCTestCase {
    private let restaurant = XCUIApplication(bundleIdentifier: "eg.sharmeats.restaurant")
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    func testFixtureSignIn() throws {
        let password = try XCTUnwrap(ProcessInfo.processInfo.environment["IOS_SMOKE_PASSWORD"])
        XCTAssertFalse(password.isEmpty)
        restaurant.launch()
        let email = restaurant.textFields["restaurant-email-input"]
        let secure = restaurant.secureTextFields["restaurant-password-input"]
        XCTAssertTrue(email.waitForExistence(timeout: 45))
        email.tap()
        email.typeText("cook@fixture.invalid\n")
        XCTAssertTrue(secure.waitForExistence(timeout: 10))
        if !secure.isHittable { restaurant.swipeUp() }
        secure.tap()
        secure.typeText(password + "\n")
        let kitchen = restaurant.staticTexts["Simulator Test Kitchen"]
        let deadline = Date().addingTimeInterval(35)
        var foundKitchen = false
        repeat {
            dismissPasswordPrompt()
            foundKitchen = kitchen.waitForExistence(timeout: 1)
        } while !foundKitchen && Date() < deadline
        XCTAssertTrue(foundKitchen, "The authenticated kitchen did not open")
        dismissPasswordPrompt()
        attachScreen(named: "signed-in-kitchen")
        restaurant.terminate()
        XCTAssertTrue(restaurant.wait(for: .notRunning, timeout: 10))
    }

    func testColdOrder() throws {
        XCTAssertTrue(restaurant.wait(for: .notRunning, timeout: 10))
        let url = try XCTUnwrap(URL(string: "sharmeatsrestaurant://order/1c5b3856-5b76-4224-8c01-5ed4a0c3ec9a"))
        restaurant.open(url)
        let openAlert = springboard.alerts.containing(
            NSPredicate(format: "label CONTAINS[c] %@", "Restaurant")
        ).firstMatch
        if openAlert.exists && openAlert.buttons["Open"].exists { openAlert.buttons["Open"].tap() }
        XCTAssertTrue(restaurant.staticTexts["SE-IOS300"].waitForExistence(timeout: 45))
        XCTAssertTrue(restaurant.staticTexts["300 EGP"].exists)
        XCTAssertTrue(restaurant.staticTexts.containing(
            NSPredicate(format: "label CONTAINS %@", "Simulator fixture meal")
        ).firstMatch.exists)
        attachScreen(named: "restored-cold-order")
    }

    private func dismissPasswordPrompt() {
        for owner in [springboard, restaurant] {
            let later = owner.buttons["Not Now"].firstMatch
            if later.exists && later.isHittable { later.tap(); return }
        }
    }

    private func attachScreen(named name: String) {
        let attachment = XCTAttachment(data: restaurant.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
