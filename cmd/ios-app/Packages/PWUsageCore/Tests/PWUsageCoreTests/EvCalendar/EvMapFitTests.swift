import Foundation
@testable import PWUsageCore
import Testing

@Suite("EV map fit")
struct EvMapFitTests {
    private func point(_ latitude: Double, _ longitude: Double) -> EvLatLng {
        EvLatLng(latitude: latitude, longitude: longitude)
    }

    @Test("no points give no region")
    func empty() {
        #expect(EvMapFit.region(home: nil, stops: []) == nil)
    }

    @Test("one point gives the smallest span, centered on it")
    func onePoint() throws {
        let region = try #require(EvMapFit.region(home: nil, stops: [point(37.5, -122.25)]))
        #expect(region.center == point(37.5, -122.25))
        #expect(region.latitudeDelta == 0.02)
        #expect(region.longitudeDelta == 0.02)
        #expect(EvMapFit.region(home: point(37.5, -122.25), stops: []) == region)
    }

    @Test("home and a stop fit with 35% around them")
    func homeAndStop() throws {
        let region = try #require(EvMapFit.region(home: point(37.0, -122.0), stops: [point(37.4, -121.0)]))
        #expect(abs(region.center.latitude - 37.2) < 1e-9)
        #expect(abs(region.center.longitude - -121.5) < 1e-9)
        #expect(abs(region.latitudeDelta - 0.4 * 1.35) < 1e-9)
        #expect(abs(region.longitudeDelta - 1.0 * 1.35) < 1e-9)
    }

    @Test("points that are close together still span 0.02 degrees")
    func smallSpread() throws {
        let region = try #require(EvMapFit.region(home: point(10, 10), stops: [point(10.001, 10.001)]))
        #expect(region.latitudeDelta == 0.02)
        #expect(region.longitudeDelta == 0.02)
    }

    @Test("points on both sides of the 180 degree meridian give a small span")
    func antimeridian() throws {
        let region = try #require(EvMapFit.region(home: point(-17.0, 179.5), stops: [point(-17.2, -179.5)]))
        #expect(abs(region.longitudeDelta - 1.0 * 1.35) < 1e-9)
        #expect(abs(abs(region.center.longitude) - 180) < 1e-9)
        #expect(abs(region.center.latitude - -17.1) < 1e-9)
    }

    @Test("a point set that wraps the world is still fitted by its smallest arc")
    func manyAcross() throws {
        let stops = [point(0, 170), point(0, -170), point(0, 175)]
        let region = try #require(EvMapFit.region(home: nil, stops: stops))
        #expect(abs(region.longitudeDelta - 20 * 1.35) < 1e-9)
    }

    @Test("padding near a pole never takes the region past 90 degrees of latitude")
    func keepsLatitudeWithinThePoles() throws {
        for stops in [[point(89.9, 10), point(89.0, 12)], [point(-89.9, 10), point(-89.0, 12)], [point(90, 0)]] {
            let region = try #require(EvMapFit.region(home: nil, stops: stops))
            #expect(region.center.latitude + region.latitudeDelta / 2 <= 90 + 1e-9)
            #expect(region.center.latitude - region.latitudeDelta / 2 >= -90 - 1e-9)
        }
    }
}
